/**
 * Suite de pruebas del pipeline de menciones.
 *
 * Corre sin credenciales: el proveedor de IA se reemplaza por un doble de prueba.
 * Uso: npm run test:e2e
 */
import 'dotenv/config';
import assert from 'node:assert/strict';
import { isInvocation } from '../discordClient.js';
import { buildConversationContext, extractMedia, stripBotMention } from '../utils/contextBuilder.js';
import { parseAIResponse } from '../handlers/message/responseParser.js';
import { splitMessage } from '../handlers/message/messageSender.js';
import { ChatProviderFactory } from '../services/ai/ChatProviderFactory.js';
import { GeminiChatAdapter } from '../services/ai/GeminiChatAdapter.js';
import { handleMention } from '../handlers/mentionHandler.js';
import { getSystemMessage } from '../utils/agentManager.js';
import { debugChannels } from '../commands/debug.js';
import { getWebSearch, setWebSearch, getPersonality, setPersonality } from '../utils/configStore.js';
import { validateImageAttachment, normalizeImageMimeType, MAX_IMAGE_SIZE, summarizeYouTubeVideo } from '../services/media/mediaProcessor.js';
import {
    MAX_ENTRIES,
    MAX_SUMMARY_LENGTH,
    sanitizeText,
    classifyError,
    recordError,
    getRecentErrors,
    getStoredErrorCount,
    clearRecentErrors
} from '../utils/errorStore.js';
import { getToolDefinitions, executeTool } from '../utils/tools/registry.js';
import {
    createTurnFeedback,
    DEFAULT_TYPING_INTERVAL_MS,
    DEFAULT_DELAYED_NOTICE_MS,
    DEFAULT_DELAYED_NOTICE_TEXT
} from '../utils/turnFeedback.js';
import { formatUserFacingError, BLOCKED_FINISH_REASONS } from '../utils/userFacingErrors.js';

const BOT_ID = 'lumi-bot-id';
const botUser = { id: BOT_ID, tag: 'Lumi#1337', username: 'Lumi' };

// ============================================================================
// DOBLES DE PRUEBA
// ============================================================================

function createMockChannel({ history = [] } = {}) {
    const sent = [];
    const typing = { count: 0 };

    const channel = {
        id: 'test-channel',
        name: 'test-channel',
        guild: null,
        sent,
        typing,
        client: { user: botUser, application: null },
        sendTyping: async () => { typing.count++; },
        send: async (options) => {
            const payload = typeof options === 'string' ? { content: options } : options;
            sent.push(payload);
            return {
                id: `sent-${sent.length}`,
                content: payload.content ?? '',
                author: botUser,
                delete: async () => { },
                edit: async () => { },
            };
        },
        messages: {
            // Devuelve del más nuevo al más viejo, como la API real de Discord
            fetch: async ({ limit = 50, before } = {}) => {
                let items = history;
                if (before) {
                    const index = history.findIndex(m => m.id === before);
                    if (index >= 0) items = history.slice(0, index);
                }
                const newestFirst = items.slice().reverse().slice(0, limit);
                return new Map(newestFirst.map(m => [m.id, m]));
            }
        }
    };

    for (const message of history) message.channel = channel;
    return channel;
}

let messageCounter = 0;
function createMockMessage({
    content = '',
    authorId = 'user-1',
    username = 'Tester',
    isBot = false,
    mentionsBot = false,
    attachments = [],
    reference = null,
    referenced = null,
    channel = null,
} = {}) {
    messageCounter++;
    const message = {
        id: `msg-${messageCounter}`,
        content,
        author: { id: isBot ? BOT_ID : authorId, username: isBot ? 'Lumi' : username, bot: isBot },
        member: { displayName: isBot ? 'Lumi' : username },
        createdAt: new Date(Date.UTC(2026, 0, 1, 12, messageCounter % 60)),
        attachments: new Map(attachments.map((a, i) => [`att-${i}`, a])),
        reference,
        client: { user: botUser, application: null },
        mentions: {
            users: new Map(mentionsBot ? [[BOT_ID, botUser]] : []),
            has(user) { return this.users.has(user.id ?? user); },
        },
        fetchReference: async () => referenced,
    };
    if (channel) message.channel = channel;
    return message;
}

/**
 * Proveedor falso: devuelve las respuestas programadas en orden.
 */
function createFakeProvider(responses) {
    const calls = [];
    return {
        calls,
        complete: async (messages, options) => {
            calls.push({ messages: JSON.parse(JSON.stringify(messages)), options });
            const next = responses.shift() ?? { content: '' };
            return {
                content: next.content ?? '',
                toolCalls: next.toolCalls ?? null,
                usage: next.usage ?? { promptTokens: 10, completionTokens: 5, totalTokens: 15, cachedTokens: 0 },
                grounding: next.grounding ?? { queries: [], sources: [], fallback: false },
                provider: 'fake',
                model: options.model,
            };
        }
    };
}

// ============================================================================
// RUNNER
// ============================================================================

let passed = 0;
let failed = 0;

async function test(name, fn) {
    try {
        await fn();
        console.log(`🟢 \x1b[32mPASS\x1b[0m ${name}`);
        passed++;
    } catch (error) {
        console.error(`🔴 \x1b[31mFAIL\x1b[0m ${name}`);
        console.error(`   ${error.message}`);
        failed++;
    }
}

// ============================================================================
// 1. DETECCIÓN DE INVOCACIÓN
// ============================================================================

await test('Responde a una mención directa del bot', () => {
    assert.equal(isInvocation(createMockMessage({ content: '<@lumi-bot-id> hola', mentionsBot: true })), true);
});

await test('Ignora un mensaje normal sin mención', () => {
    assert.equal(isInvocation(createMockMessage({ content: 'hablando entre nosotros' })), false);
});

await test('Ignora @everyone y menciones de rol', () => {
    const message = createMockMessage({ content: '@everyone reunión ahora' });
    message.mentions.everyone = true;
    message.mentions.roles = new Map([['role-1', { id: 'role-1' }]]);
    assert.equal(isInvocation(message), false);
});

// ============================================================================
// 2. CONTEXTO LEÍDO DESDE DISCORD
// ============================================================================

await test('Limpia la mención del texto', () => {
    assert.equal(stripBotMention('<@lumi-bot-id> qué hora es', BOT_ID), 'qué hora es');
    assert.equal(stripBotMention('<@!lumi-bot-id>  hola', BOT_ID), 'hola');
});

await test('Detecta audio adjunto y no confunde otros archivos', () => {
    const audio = createMockMessage({
        attachments: [{ url: 'http://x/a.ogg', contentType: 'audio/ogg; codecs=opus', name: 'nota.ogg', size: 1000 }]
    });
    const media = extractMedia(audio);
    assert.equal(media.length, 1);
    assert.equal(media[0].type, 'audio');
    assert.equal(media[0].mimeType, 'audio/ogg');

    const doc = createMockMessage({
        attachments: [{ url: 'http://x/a.pdf', contentType: 'application/pdf', name: 'doc.pdf', size: 10 }]
    });
    assert.equal(extractMedia(doc), null);
});

await test('Construye el contexto en orden cronológico y agrupa por rol', async () => {
    const history = [
        createMockMessage({ content: 'primero', username: 'Ana' }),
        createMockMessage({ content: 'segundo', username: 'Beto' }),
        createMockMessage({ content: 'respuesta del bot', isBot: true }),
    ];
    const channel = createMockChannel({ history });
    const trigger = createMockMessage({
        content: '<@lumi-bot-id> resume la conversación',
        username: 'Ana',
        mentionsBot: true,
        channel,
    });
    history.push(trigger);

    const context = await buildConversationContext(trigger, { limit: 10 });

    assert.equal(context.length, 3, 'debe agrupar los dos mensajes de usuario en un bloque');
    assert.equal(context[0].role, 'user');
    assert.ok(context[0].content.includes('Ana: primero'));
    assert.ok(context[0].content.includes('Beto: segundo'));
    assert.equal(context[1].role, 'assistant');
    assert.equal(context[1].content, 'respuesta del bot');

    const last = context[2];
    assert.equal(last.role, 'user');
    assert.ok(last.content.includes('resume la conversación'));
    assert.ok(!last.content.includes('<@'), 'la mención no debe llegar al modelo');
});

await test('Respeta el límite de mensajes de contexto', async () => {
    const history = Array.from({ length: 30 }, (_, i) =>
        createMockMessage({ content: `mensaje ${i}`, username: 'Ana' }));
    const channel = createMockChannel({ history });
    const trigger = createMockMessage({ content: '<@lumi-bot-id> hola', mentionsBot: true, channel });
    history.push(trigger);

    const context = await buildConversationContext(trigger, { limit: 5 });
    // Los 5 previos se agrupan en un bloque 'user' + el mensaje de la mención
    assert.equal(context.length, 2);
    assert.ok(context[0].content.includes('mensaje 29'));
    assert.ok(!context[0].content.includes('mensaje 24'), 'no debe traer más de 5 mensajes');
});

await test('Incluye el mensaje citado cuando se responde a alguien', async () => {
    const channel = createMockChannel({ history: [] });
    const quoted = createMockMessage({ content: 'el deploy falló', username: 'Beto' });
    const trigger = createMockMessage({
        content: '<@lumi-bot-id> por qué?',
        mentionsBot: true,
        reference: { messageId: quoted.id },
        referenced: quoted,
        channel,
    });

    const context = await buildConversationContext(trigger, { limit: 5 });
    assert.ok(context.at(-1).content.includes('el deploy falló'));
});

await test('Sobrevive a un canal sin permiso de leer historial', async () => {
    const channel = createMockChannel({ history: [] });
    channel.messages.fetch = async () => { throw new Error('Missing Access'); };
    const trigger = createMockMessage({ content: '<@lumi-bot-id> hola', mentionsBot: true, channel });

    const context = await buildConversationContext(trigger, { limit: 10 });
    assert.equal(context.length, 1, 'debe quedar solo el mensaje de la mención');
});

// ============================================================================
// 3. PARSEO DE RESPUESTAS
// ============================================================================

await test('Parsea el formato XML esperado', () => {
    const parsed = parseAIResponse('<THOUGHT>pienso</THOUGHT><MESSAGE><TEXT_CONTENT>Hola</TEXT_CONTENT><REACTION>🔥</REACTION></MESSAGE>');
    assert.equal(parsed.thought, 'pienso');
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].text_content, 'Hola');
    assert.equal(parsed.messages[0].reaction, '🔥');
});

await test('Preserva bloques de código dentro de la respuesta', () => {
    const raw = '```xml\n<MESSAGE><TEXT_CONTENT>Usa:\n```js\nconst a = 1;\n```\n</TEXT_CONTENT></MESSAGE>\n```';
    const parsed = parseAIResponse(raw);
    assert.ok(parsed.messages[0].text_content.includes('```js'), 'el bloque de código interno debe sobrevivir');
});

await test('Responde igual si el modelo ignora el formato XML', () => {
    const parsed = parseAIResponse('El puerto por defecto es 3000.');
    assert.equal(parsed.messages.length, 1);
    assert.equal(parsed.messages[0].text_content, 'El puerto por defecto es 3000.');
});

await test('Trata NULL como ausencia de valor', () => {
    const parsed = parseAIResponse('<MESSAGE><TEXT_CONTENT>hola</TEXT_CONTENT><REACTION>NULL</REACTION><ATTACHMENT>NULL</ATTACHMENT></MESSAGE>');
    assert.equal(parsed.messages[0].reaction, null);
    assert.equal(parsed.messages[0].attachment, null);
});

await test('Gemini 4 Hydrogen es el default, omite muestreo deprecado y usa timeout 25s', async () => {
    const adapter = new GeminiChatAdapter({ apiKey: 'test-key' });
    let request;
    adapter.client = {
        models: {
            generateContent: async (payload) => {
                request = payload;
                return {
                    text: '',
                    usageMetadata: {},
                    candidates: [{ content: { parts: [{ functionCall: { name: 'rng_tool', args: { mode: 'ROLL' } } }] } }]
                };
            }
        }
    };

    const response = await adapter.complete(
        [{ role: 'user', content: 'hola' }],
        {
            temperature: 0.7,
            tools: [{ function: { name: 'rng_tool', description: 'Roll dice', parameters: { type: 'object', properties: {} } } }],
            toolChoice: 'auto'
        }
    );

    assert.equal(response.model, 'gemini-4-hydrogen');
    assert.equal(request.model, 'gemini-4-hydrogen');
    assert.equal('temperature' in request.config, false);
    assert.equal(request.config.thinkingConfig.thinkingLevel, 'low');
    assert.equal(request.config.httpOptions.timeout, 25000);
    assert.equal(request.config.toolConfig.functionCallingConfig.mode, 'auto');
    assert.equal(request.config.tools[0].functionDeclarations[0].name, 'rng_tool');
    assert.equal(response.toolCalls[0].function.name, 'rng_tool');
});

await test('Gemini 3.7 y 3.8 Flash omiten muestreo deprecado con timeout 15s', async () => {
    const adapter = new GeminiChatAdapter({ apiKey: 'test-key' });
    const requests = [];
    adapter.client = {
        models: {
            generateContent: async (payload) => {
                requests.push(payload);
                return { text: 'ok', usageMetadata: {} };
            }
        }
    };

    for (const model of ['gemini-3.7-flash', 'gemini-3.8-flash']) {
        await adapter.complete(
            [{ role: 'user', content: 'hola' }],
            { model, temperature: 0.7 }
        );
    }

    assert.equal(requests.length, 2);
    for (const req of requests) {
        assert.equal('temperature' in req.config, false);
        assert.equal(req.config.thinkingConfig.thinkingLevel, 'low');
        assert.equal(req.config.httpOptions.timeout, 15000);
    }
});

await test('Gemini anterior conserva temperatura configurable', async () => {
    const adapter = new GeminiChatAdapter({ apiKey: 'test-key' });
    let request;
    adapter.client = {
        models: {
            generateContent: async (payload) => {
                request = payload;
                return { text: 'ok', usageMetadata: {} };
            }
        }
    };

    await adapter.complete(
        [{ role: 'user', content: 'hola' }],
        { model: 'gemini-3.1-flash-lite', temperature: 0.4 }
    );

    assert.equal(request.config.temperature, 0.4);
});

await test('Gemini 4 Hydrogen acota 504 DEADLINE_EXCEEDED y timeouts para fallback', async () => {
    const adapter = new GeminiChatAdapter({ apiKey: 'test-key' });
    let attempts = 0;
    adapter.client = {
        models: {
            generateContent: async () => {
                attempts++;
                const error = new Error('{"error":{"code":504,"message":"Deadline expired","status":"DEADLINE_EXCEEDED"}}');
                error.status = 504;
                throw error;
            }
        }
    };

    await assert.rejects(
        adapter.complete([{ role: 'user', content: 'hola' }], { model: 'gemini-4-hydrogen' }),
        (error) => error.httpStatus === 504
    );
    assert.equal(attempts, 2);
});

await test('Gemini 3.7 acota timeouts ETIMEDOUT y los expone al fallback', async () => {
    const adapter = new GeminiChatAdapter({ apiKey: 'test-key' });
    let attempts = 0;
    adapter.client = {
        models: {
            generateContent: async () => {
                attempts++;
                const error = new Error('request timeout');
                error.code = 'ETIMEDOUT';
                throw error;
            }
        }
    };

    await assert.rejects(
        adapter.complete([{ role: 'user', content: 'hola' }], { model: 'gemini-3.7-flash' }),
        (error) => error.httpStatus === 503
    );
    assert.equal(attempts, 2);
});

// ============================================================================
// 4. DIVISIÓN DE MENSAJES LARGOS
// ============================================================================

await test('Divide respuestas largas sin perder contenido ni romper el código', () => {
    const long = 'intro\n```js\n'
        + Array.from({ length: 200 }, (_, i) => `const linea${i} = ${i};`).join('\n')
        + '\n```\nfin';
    const chunks = splitMessage(long);

    assert.ok(chunks.length > 1, 'debe partirse en varios mensajes');
    for (const chunk of chunks) {
        assert.ok(chunk.length <= 2000, `chunk de ${chunk.length} caracteres excede el límite`);
        assert.equal((chunk.match(/```/g) || []).length % 2, 0, 'bloques de código balanceados');
    }
    const normalize = s => s.replace(/```\w*/g, '').replace(/\s+/g, '');
    assert.equal(normalize(chunks.join('\n')), normalize(long), 'no se debe perder contenido');
});

// ============================================================================
// 5. PIPELINE COMPLETO (con proveedor falso)
// ============================================================================

const realCreateProvider = ChatProviderFactory.createProvider;

await test('Pipeline completo: responde citando el mensaje que lo mencionó', async () => {
    const fake = createFakeProvider([
        { content: '<MESSAGE><TEXT_CONTENT>El puerto es 3000.</TEXT_CONTENT></MESSAGE>' }
    ]);
    ChatProviderFactory.createProvider = () => fake;

    try {
        const history = [createMockMessage({ content: 'alguien sabe el puerto?', username: 'Ana' })];
        const channel = createMockChannel({ history });
        const trigger = createMockMessage({
            content: '<@lumi-bot-id> en qué puerto corre?',
            mentionsBot: true,
            channel,
        });
        history.push(trigger);

        await handleMention(trigger);

        assert.equal(channel.sent.length, 1, 'debe enviar exactamente un mensaje');
        assert.equal(channel.sent[0].content, 'El puerto es 3000.');
        assert.deepEqual(channel.sent[0].reply, { messageReference: trigger.id });
        assert.equal(channel.typing.count, 1, 'debe mostrar el indicador de escritura');

        // El system prompt y el contexto llegaron al modelo
        const sentToModel = fake.calls[0].messages;
        assert.equal(sentToModel[0].role, 'system');
        assert.ok(sentToModel.at(-1).content.includes('en qué puerto corre?'));
        assert.ok(sentToModel.some(m => m.content?.includes('alguien sabe el puerto?')), 'debe incluir el contexto del canal');
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

await test('Pipeline completo: ejecuta una tool y luego responde', async () => {
    const fake = createFakeProvider([
        {
            content: '',
            toolCalls: [{
                id: 'call-1',
                function: { name: 'rng_tool', arguments: JSON.stringify({ mode: 'ROLL', dice: '1d6' }) }
            }]
        },
        { content: '<MESSAGE><TEXT_CONTENT>Salió un 4.</TEXT_CONTENT></MESSAGE>' }
    ]);
    ChatProviderFactory.createProvider = () => fake;

    try {
        const channel = createMockChannel({ history: [] });
        const trigger = createMockMessage({
            content: '<@lumi-bot-id> tira un dado',
            mentionsBot: true,
            channel,
        });

        await handleMention(trigger);

        assert.equal(fake.calls.length, 2, 'debe llamar al modelo otra vez con el resultado de la tool');
        const secondCall = fake.calls[1].messages;
        assert.ok(secondCall.some(m => m.role === 'tool'), 'el resultado de la tool debe ir en el historial');
        assert.equal(channel.sent.at(-1).content, 'Salió un 4.');
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

await test('Pipeline fallback: cae en cascada ante 504 DEADLINE_EXCEEDED y 503', async () => {
    const modelsTried = [];
    ChatProviderFactory.createProvider = () => ({
        complete: async (_messages, options) => {
            modelsTried.push(options.model);
            if (modelsTried.length === 1) {
                const err = new Error('{"error":{"code":504,"message":"Deadline expired","status":"DEADLINE_EXCEEDED"}}');
                err.status = 504;
                throw err;
            }
            if (modelsTried.length === 2) {
                const err = new Error('This model is currently experiencing high demand.');
                err.status = 503;
                throw err;
            }
            return {
                content: '<MESSAGE><TEXT_CONTENT>Respuesta desde respaldo.</TEXT_CONTENT></MESSAGE>',
                toolCalls: [],
                usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
                provider: 'fake',
                model: options.model,
            };
        }
    });

    try {
        const channel = createMockChannel({ history: [] });
        const trigger = createMockMessage({
            content: '<@lumi-bot-id> prueba fallback',
            mentionsBot: true,
            channel,
        });

        await handleMention(trigger);

        assert.equal(modelsTried.length, 3);
        assert.equal(modelsTried[1], 'gemini-3.8-flash');
        assert.equal(modelsTried[2], 'gemini-3.5-flash-lite');
        assert.equal(channel.sent.at(-1).content, 'Respuesta desde respaldo.');
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

await test('Pipeline GIF: tool result becomes a Discord-compatible attachment', async () => {
    const originalFetch = globalThis.fetch;
    const originalKey = process.env.KLIPY_API_KEY;
    process.env.KLIPY_API_KEY = 'test-klipy-key';
    globalThis.fetch = async () => ({
        ok: true,
        status: 200,
        json: async () => ({
            results: [{ media_formats: { gif: { url: 'https://media.klipy.com/celebrate.gif' } } }]
        })
    });

    let calls = 0;
    const fake = {
        complete: async (messages, options) => {
            calls++;
            if (calls === 1) {
                return {
                    content: '',
                    toolCalls: [{
                        id: 'gif-call-1',
                        function: { name: 'gif_tool', arguments: JSON.stringify({ search_term: 'celebration' }) }
                    }],
                    provider: 'fake',
                    model: options.model,
                };
            }

            const toolMessage = messages.find(message => message.role === 'tool' && message.name === 'gif_tool');
            const gif = JSON.parse(toolMessage.content);
            return {
                content: `<MESSAGE><TEXT_CONTENT>¡Funcionó!</TEXT_CONTENT><ATTACHMENT>${gif.result}</ATTACHMENT></MESSAGE>`,
                toolCalls: null,
                provider: 'fake',
                model: options.model,
            };
        }
    };
    ChatProviderFactory.createProvider = () => fake;

    try {
        const channel = createMockChannel({ history: [] });
        const trigger = createMockMessage({
            content: '<@lumi-bot-id> manda un gif de celebración',
            mentionsBot: true,
            channel,
        });

        await handleMention(trigger);

        assert.equal(calls, 2, 'model should receive the GIF tool result');
        assert.equal(channel.sent.length, 1);
        assert.equal(channel.sent[0].content, '¡Funcionó!\nhttps://media.klipy.com/celebrate.gif');
        assert.equal(channel.sent[0].files, undefined, 'GIF should embed by URL instead of upload');
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
        globalThis.fetch = originalFetch;
        if (originalKey === undefined) delete process.env.KLIPY_API_KEY;
        else process.env.KLIPY_API_KEY = originalKey;
    }
});

await test('Pipeline completo: cambia de modelo si el principal agota la cuota', async () => {
    let attempts = 0;
    const fake = {
        complete: async (messages, options) => {
            attempts++;
            if (attempts === 1) {
                const error = new Error('429 RESOURCE_EXHAUSTED');
                error.status = 429;
                throw error;
            }
            return {
                content: '<MESSAGE><TEXT_CONTENT>Respondo con el modelo de respaldo.</TEXT_CONTENT></MESSAGE>',
                toolCalls: null,
                usage: null,
                provider: 'fake',
                model: options.model,
            };
        }
    };
    ChatProviderFactory.createProvider = () => fake;

    try {
        const channel = createMockChannel({ history: [] });
        const trigger = createMockMessage({ content: '<@lumi-bot-id> hola', mentionsBot: true, channel });

        await handleMention(trigger);

        assert.equal(attempts, 2, 'debe reintentar con el modelo de respaldo');
        assert.equal(channel.sent.at(-1).content, 'Respondo con el modelo de respaldo.');
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

await test('Pipeline completo: responde con un mensaje de error seguro si el modelo falla del todo', async () => {
    const fake = {
        complete: async () => { throw new Error('Bad Request: internal secret detail'); }
    };
    ChatProviderFactory.createProvider = () => fake;

    try {
        const channel = createMockChannel({ history: [] });
        const trigger = createMockMessage({ content: '<@lumi-bot-id> hola', mentionsBot: true, channel });

        await handleMention(trigger);
        assert.equal(channel.sent.length, 1, 'debe enviar una respuesta de error amigable en lugar de fallar en silencio');
        assert.equal(channel.sent[0].reply?.messageReference, trigger.id, 'debe responder citando el mensaje original');
        assert.equal(channel.sent[0].content.includes('Bad Request'), false, 'no debe filtrar err.message');
        assert.equal(channel.sent[0].content.includes('internal secret detail'), false, 'no debe filtrar err.message');
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

// ============================================================================
// 6. ADJUNTOS DE IMAGEN Y MULTIMODAL (LUMI-007)
// ============================================================================

await test('Valida y normaliza adjuntos de imagen soportados (PNG, JPEG, WEBP, GIF)', () => {
    const png = validateImageAttachment({
        contentType: 'image/png',
        name: 'test.png',
        url: 'http://cdn/test.png',
        size: 1024
    });
    assert.equal(png.valid, true);
    assert.equal(png.media.type, 'image');
    assert.equal(png.media.mimeType, 'image/png');

    const jpg = validateImageAttachment({
        contentType: 'image/jpg',
        name: 'test.jpg',
        url: 'http://cdn/test.jpg',
        size: 2048
    });
    assert.equal(jpg.valid, true);
    assert.equal(jpg.media.mimeType, 'image/jpeg', 'image/jpg debe normalizarse a image/jpeg');

    const webp = validateImageAttachment({
        contentType: 'image/webp; charset=utf-8',
        name: 'test.webp',
        url: 'http://cdn/test.webp',
        size: 3000
    });
    assert.equal(webp.valid, true);
    assert.equal(webp.media.mimeType, 'image/webp');

    const gif = validateImageAttachment({
        contentType: 'image/gif',
        name: 'anim.gif',
        url: 'http://cdn/anim.gif',
        size: 4000
    });
    assert.equal(gif.valid, true);
    assert.equal(gif.media.mimeType, 'image/gif');
});

await test('Deduce MIME type de imagen por extensión cuando no hay contentType', () => {
    assert.equal(normalizeImageMimeType('', 'foto.png'), 'image/png');
    assert.equal(normalizeImageMimeType('application/octet-stream', 'foto.jpg'), 'image/jpeg');
    assert.equal(normalizeImageMimeType(null, 'foto.webp'), 'image/webp');
    assert.equal(normalizeImageMimeType(undefined, 'foto.gif'), 'image/gif');
    assert.equal(normalizeImageMimeType('image/png', 'foto.bin'), 'image/png');
    assert.equal(normalizeImageMimeType('', 'archivo.pdf'), '');
});

await test('Rechaza imágenes que exceden el tamaño máximo permitido (10 MB)', () => {
    const oversized = validateImageAttachment({
        contentType: 'image/png',
        name: 'huge.png',
        url: 'http://cdn/huge.png',
        size: MAX_IMAGE_SIZE + 100
    });
    assert.equal(oversized.valid, false);
    assert.equal(oversized.reason, 'oversized');
    assert.ok(oversized.error.includes('10 MB'));
});

await test('Rechaza adjuntos con formatos o MIME types no soportados', () => {
    const tiff = validateImageAttachment({
        contentType: 'image/tiff',
        name: 'photo.tiff',
        url: 'http://cdn/photo.tiff',
        size: 5000
    });
    assert.equal(tiff.valid, false);
    assert.equal(tiff.reason, 'unsupported');
    assert.ok(tiff.error.includes('image/tiff'));

    const pdf = validateImageAttachment({
        contentType: 'application/pdf',
        name: 'doc.pdf',
        url: 'http://cdn/doc.pdf',
        size: 1000
    });
    assert.equal(pdf.valid, false);
    assert.equal(pdf.reason, 'unsupported');
    assert.ok(pdf.error.includes('application/pdf'));
});

await test('GeminiChatAdapter genera inlineData multimodal para adjuntos de imagen', async () => {
    const adapter = new GeminiChatAdapter({ apiKey: 'test-key' });
    let request;
    adapter.client = {
        models: {
            generateContent: async (payload) => {
                request = payload;
                return { text: 'Veo un gato.', usageMetadata: {} };
            }
        }
    };

    const messages = [
        {
            role: 'user',
            content: '¿Qué hay en esta imagen?',
            mediaAttachments: [
                {
                    type: 'image',
                    mimeType: 'image/png',
                    data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
                    filename: 'cat.png',
                    size: 100
                }
            ]
        }
    ];

    const response = await adapter.complete(messages, { model: 'gemini-3.7-flash' });
    assert.equal(response.content, 'Veo un gato.');

    // Verificar que request.contents tiene las partes text e inlineData
    const userParts = request.contents[0].parts;
    assert.equal(userParts.length, 2);
    assert.equal(userParts[0].text, '¿Qué hay en esta imagen?');
    assert.deepEqual(userParts[1], {
        inlineData: {
            mimeType: 'image/png',
            data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
        }
    });
});

await test('GeminiChatAdapter descarga imagen por URL y genera inlineData', async () => {
    const adapter = new GeminiChatAdapter({ apiKey: 'test-key' });
    let request;
    adapter.client = {
        models: {
            generateContent: async (payload) => {
                request = payload;
                return { text: 'ok', usageMetadata: {} };
            }
        }
    };

    const originalFetch = globalThis.fetch;
    const testBytes = Buffer.from('fake-webp-binary-data');
    globalThis.fetch = async (url) => {
        if (url === 'http://cdn/image.webp') {
            return {
                ok: true,
                status: 200,
                arrayBuffer: async () => testBytes.buffer.slice(testBytes.byteOffset, testBytes.byteOffset + testBytes.byteLength)
            };
        }
        return originalFetch(url);
    };

    try {
        await adapter.complete([
            {
                role: 'user',
                content: 'describe esto',
                mediaAttachments: [
                    {
                        type: 'image',
                        mimeType: 'image/webp',
                        url: 'http://cdn/image.webp',
                        filename: 'image.webp',
                        size: testBytes.length
                    }
                ]
            }
        ], { model: 'gemini-3.7-flash' });

        const userParts = request.contents[0].parts;
        assert.equal(userParts.length, 2);
        assert.deepEqual(userParts[1], {
            inlineData: {
                mimeType: 'image/webp',
                data: testBytes.toString('base64')
            }
        });
    } finally {
        globalThis.fetch = originalFetch;
    }
});

await test('Pipeline AC-1: Procesa adjuntos de imagen soportados (PNG/JPEG/WEBP) vía multimodal', async () => {
    let receivedMessages = null;
    const fake = {
        complete: async (messages, options) => {
            receivedMessages = messages;
            return {
                content: '<MESSAGE><TEXT_CONTENT>Es un círculo rojo.</TEXT_CONTENT></MESSAGE>',
                toolCalls: null,
                provider: 'fake',
                model: options.model,
            };
        }
    };
    ChatProviderFactory.createProvider = () => fake;

    try {
        const channel = createMockChannel({ history: [] });
        const trigger = createMockMessage({
            content: '<@lumi-bot-id> qué ves aquí?',
            mentionsBot: true,
            attachments: [
                {
                    url: 'http://cdn/circle.png',
                    contentType: 'image/png',
                    name: 'circle.png',
                    size: 2048,
                    data: 'base64-circle-png'
                }
            ],
            channel,
        });

        await handleMention(trigger);

        assert.ok(receivedMessages, 'debe llamar al modelo');
        const userMsg = receivedMessages.find(m => m.role === 'user');
        assert.ok(userMsg?.mediaAttachments, 'debe incluir mediaAttachments');
        assert.equal(userMsg.mediaAttachments.length, 1);
        assert.equal(userMsg.mediaAttachments[0].type, 'image');
        assert.equal(userMsg.mediaAttachments[0].mimeType, 'image/png');
        assert.equal(channel.sent.length, 1);
        assert.equal(channel.sent[0].content, 'Es un círculo rojo.');
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

await test('Pipeline AC-1: Extrae imagen del mensaje citado si la mención no trae adjuntos', async () => {
    let receivedMessages = null;
    const fake = {
        complete: async (messages, options) => {
            receivedMessages = messages;
            return {
                content: '<MESSAGE><TEXT_CONTENT>Es un meme en formato webp.</TEXT_CONTENT></MESSAGE>',
                toolCalls: null,
                provider: 'fake',
                model: options.model,
            };
        }
    };
    ChatProviderFactory.createProvider = () => fake;

    try {
        const channel = createMockChannel({ history: [] });
        const quoted = createMockMessage({
            content: 'miren esto',
            username: 'Beto',
            attachments: [
                {
                    url: 'http://cdn/meme.webp',
                    contentType: 'image/webp',
                    name: 'meme.webp',
                    size: 5000,
                    data: 'base64-meme-webp'
                }
            ]
        });
        const trigger = createMockMessage({
            content: '<@lumi-bot-id> qué es eso?',
            mentionsBot: true,
            reference: { messageId: quoted.id },
            referenced: quoted,
            channel,
        });

        await handleMention(trigger);

        assert.ok(receivedMessages, 'debe llamar al modelo');
        const userMsg = receivedMessages.find(m => m.role === 'user');
        assert.ok(userMsg?.mediaAttachments, 'debe incluir mediaAttachments extraídos del citado');
        assert.equal(userMsg.mediaAttachments.length, 1);
        assert.equal(userMsg.mediaAttachments[0].mimeType, 'image/webp');
        assert.equal(channel.sent.length, 1);
        assert.equal(channel.sent[0].content, 'Es un meme en formato webp.');
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

await test('Pipeline AC-2: Rechaza adjuntos no soportados (MIME) con mensaje claro y sin llamar al modelo', async () => {
    let modelCalled = false;
    const fake = {
        complete: async () => {
            modelCalled = true;
            return { content: 'no debería llegar aquí' };
        }
    };
    ChatProviderFactory.createProvider = () => fake;

    try {
        const channel = createMockChannel({ history: [] });
        const trigger = createMockMessage({
            content: '<@lumi-bot-id> lee este pdf',
            mentionsBot: true,
            attachments: [
                {
                    url: 'http://cdn/reporte.pdf',
                    contentType: 'application/pdf',
                    name: 'reporte.pdf',
                    size: 1024
                }
            ],
            channel,
        });

        await handleMention(trigger);

        assert.equal(modelCalled, false, 'no debe llamar al modelo cuando el adjunto es rechazado');
        assert.equal(channel.sent.length, 1, 'debe responder con mensaje de error');
        assert.ok(
            channel.sent[0].content.includes('no es compatible'),
            'el mensaje debe explicar que el formato no es compatible'
        );
        assert.deepEqual(channel.sent[0].reply, { messageReference: trigger.id });
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

await test('Pipeline AC-2: Rechaza imágenes que exceden el tamaño máximo con mensaje claro y sin llamar al modelo', async () => {
    let modelCalled = false;
    const fake = {
        complete: async () => {
            modelCalled = true;
            return { content: 'no debería llegar aquí' };
        }
    };
    ChatProviderFactory.createProvider = () => fake;

    try {
        const channel = createMockChannel({ history: [] });
        const trigger = createMockMessage({
            content: '<@lumi-bot-id> mira esta imagen gigante',
            mentionsBot: true,
            attachments: [
                {
                    url: 'http://cdn/gigante.png',
                    contentType: 'image/png',
                    name: 'gigante.png',
                    size: 15 * 1024 * 1024 // 15 MB > 10 MB
                }
            ],
            channel,
        });

        await handleMention(trigger);

        assert.equal(modelCalled, false, 'no debe llamar al modelo cuando el adjunto es sobredimensionado');
        assert.equal(channel.sent.length, 1, 'debe enviar mensaje de rechazo');
        assert.ok(
            channel.sent[0].content.includes('tamaño') || channel.sent[0].content.includes('10 MB'),
            'el mensaje debe indicar el límite de tamaño'
        );
        assert.deepEqual(channel.sent[0].reply, { messageReference: trigger.id });
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

await test('Pipeline AC-2: Rechaza adjunto no soportado o sobredimensionado en el mensaje citado', async () => {
    let modelCalled = false;
    const fake = {
        complete: async () => {
            modelCalled = true;
            return { content: 'no debería llegar aquí' };
        }
    };
    ChatProviderFactory.createProvider = () => fake;

    try {
        const channel = createMockChannel({ history: [] });
        const quoted = createMockMessage({
            content: 'acá está el archivo',
            username: 'Beto',
            attachments: [
                {
                    url: 'http://cdn/pesado.png',
                    contentType: 'image/png',
                    name: 'pesado.png',
                    size: 12 * 1024 * 1024 // 12 MB
                }
            ]
        });
        const trigger = createMockMessage({
            content: '<@lumi-bot-id> revisa el archivo de Beto',
            mentionsBot: true,
            reference: { messageId: quoted.id },
            referenced: quoted,
            channel,
        });

        await handleMention(trigger);

        assert.equal(modelCalled, false, 'no debe llamar al modelo');
        assert.equal(channel.sent.length, 1);
        assert.ok(
            channel.sent[0].content.includes('tamaño') || channel.sent[0].content.includes('10 MB'),
            'debe rechazar la imagen citada por tamaño excesivo'
        );
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

// ============================================================================
// 7. PROMPT CACHING & TELEMETRÍA (LUMI-017)
// ============================================================================

await test('GeminiChatAdapter extrae cachedTokens de usageMetadata y usa 0 por defecto', async () => {
    const adapter = new GeminiChatAdapter({ apiKey: 'test-key' });
    const responses = [
        { text: 'ok', usageMetadata: { promptTokenCount: 2500, candidatesTokenCount: 40, totalTokenCount: 2540, cachedContentTokenCount: 1800 } },
        { text: 'ok', usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 20, totalTokenCount: 520 } }
    ];
    adapter.client = { models: { generateContent: async () => responses.shift() } };

    const withCache = await adapter.complete([{ role: 'user', content: 'hola' }]);
    assert.equal(withCache.usage.cachedTokens, 1800);
    assert.equal(withCache.usage.promptTokens, 2500);

    const withoutCache = await adapter.complete([{ role: 'user', content: 'hola' }]);
    assert.equal(withoutCache.usage.cachedTokens, 0);
});

await test('Pipeline agrega cachedTokens en iteraciones de tools y lo muestra en debug full', async () => {
    const fake = createFakeProvider([
        {
            content: '',
            toolCalls: [{ id: 'c1', function: { name: 'rng_tool', arguments: JSON.stringify({ mode: 'ROLL', dice: '1d6' }) } }],
            usage: { promptTokens: 2000, completionTokens: 30, totalTokens: 2030, cachedTokens: 1200 }
        },
        {
            content: '<MESSAGE><TEXT_CONTENT>Listo.</TEXT_CONTENT></MESSAGE>',
            usage: { promptTokens: 2200, completionTokens: 20, totalTokens: 2220, cachedTokens: 1950 }
        }
    ]);
    ChatProviderFactory.createProvider = () => fake;
    const channel = createMockChannel({ history: [] });
    debugChannels.set(channel.id, 'full');

    try {
        const trigger = createMockMessage({ content: '<@lumi-bot-id> tira dado', mentionsBot: true, channel });
        await handleMention(trigger);

        const debugMsg = channel.sent.find(m => m.content?.includes('**[DEBUG OUTPUT]**'));
        assert.ok(debugMsg, 'debe enviar debug output en modo full');
        assert.ok(debugMsg.content.includes('Prompt: 4200 (Cached: 3150, 75%)'), `debug debe mostrar cachedTokens agregados: ${debugMsg.content}`);
    } finally {
        debugChannels.delete(channel.id);
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

await test('getSystemMessage ordena emojis de forma determinista y mantiene secciones estáticas antes de las dinámicas', async () => {
    const makeEmojiCache = (names) => ({
        size: names.length,
        map: (fn) => names.map(name => fn({ name }))
    });
    const ctxA = {
        persona: 'lumi',
        client: { application: { emojis: { cache: makeEmojiCache(['zeta', 'sappy_wave', 'alpha']) } } },
        guild: { id: 'g-1', emojis: { cache: makeEmojiCache(['pepe', 'alpha']) } }
    };
    const ctxB = {
        persona: 'lumi',
        client: { application: { emojis: { cache: makeEmojiCache(['alpha', 'zeta', 'sappy_wave']) } } },
        guild: { id: 'g-1', emojis: { cache: makeEmojiCache(['alpha', 'pepe']) } }
    };

    const promptA = await getSystemMessage(ctxA);
    const promptB = await getSystemMessage(ctxB);
    assert.equal(promptA, promptB, 'el systemInstruction debe ser idéntico sin importar el orden del cache');
    assert.ok(promptA.includes('LISTA:\nalpha, pepe, sappy_wave (foca), zeta'), 'emojis deben ir ordenados alfabéticamente y deduplicados');
    assert.ok(promptA.indexOf('## USO DE HERRAMIENTAS (GIFs)') < promptA.indexOf('## EMOJIS DISPONIBLES'), 'reglas estáticas deben preceder a los emojis del servidor');
});

// ============================================================================
// 8. GEMINI GOOGLE SEARCH GROUNDING (LUMI-018)
// ============================================================================

await test('GeminiChatAdapter inyecta googleSearch cuando webSearch=true y normaliza groundingMetadata', async () => {
    const adapter = new GeminiChatAdapter({ apiKey: 'test-key' });
    const requests = [];
    adapter.client = {
        models: {
            generateContent: async (payload) => {
                requests.push(JSON.parse(JSON.stringify(payload)));
                return {
                    text: 'ok',
                    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 20, totalTokenCount: 120 },
                    candidates: [{
                        groundingMetadata: {
                            webSearchQueries: ['  clima santiago  ', 'clima santiago', ''],
                            groundingChunks: [
                                { web: { title: 'MeteoChile', uri: 'https://meteochile.gob.cl' } },
                                { web: { title: 'MeteoChile dup', uri: 'https://meteochile.gob.cl' } },
                                { web: { title: 'AccuWeather', uri: 'https://accuweather.com' } }
                            ]
                        }
                    }]
                };
            }
        }
    };

    const sampleTools = [{ function: { name: 'rng_tool', description: 'Roll', parameters: { type: 'object', properties: {} } } }];
    const enabled = await adapter.complete([{ role: 'user', content: 'clima hoy' }], {
        tools: sampleTools,
        toolChoice: 'auto',
        webSearch: true
    });
    assert.equal(requests[0].config.tools.length, 2);
    assert.ok(requests[0].config.tools[0].functionDeclarations, 'debe conservar functionDeclarations');
    assert.deepEqual(requests[0].config.tools[1], { googleSearch: {} });
    assert.deepEqual(enabled.grounding.queries, ['clima santiago']);
    assert.equal(enabled.grounding.sources.length, 2);
    assert.equal(enabled.grounding.fallback, false);

    await adapter.complete([{ role: 'user', content: 'clima hoy' }], {
        tools: sampleTools,
        toolChoice: 'auto',
        webSearch: false
    });
    assert.equal(requests[1].config.tools.length, 1);
    assert.equal(requests[1].config.tools.some(t => 'googleSearch' in t), false);
});

await test('GeminiChatAdapter degrada sin googleSearch ante 400 de herramientas combinadas preservando functionDeclarations', async () => {
    const adapter = new GeminiChatAdapter({ apiKey: 'test-key' });
    const requests = [];
    adapter.client = {
        models: {
            generateContent: async (payload) => {
                requests.push(JSON.parse(JSON.stringify(payload)));
                if (requests.length === 1) {
                    const err = new Error('{"error":{"code":400,"message":"Tool use with google_search and function_declarations is unsupported","status":"INVALID_ARGUMENT"}}');
                    err.status = 400;
                    throw err;
                }
                return {
                    text: '',
                    usageMetadata: {},
                    candidates: [{ content: { parts: [{ functionCall: { name: 'rng_tool', args: { mode: 'ROLL' } } }] } }]
                };
            }
        }
    };

    const res = await adapter.complete([{ role: 'user', content: 'tira dado' }], {
        model: 'gemini-3.5-flash-lite',
        tools: [{ function: { name: 'rng_tool', description: 'Roll', parameters: { type: 'object', properties: {} } } }],
        toolChoice: 'auto',
        webSearch: true
    });

    assert.equal(requests.length, 2, 'debe reintentar exactamente una vez sin googleSearch');
    assert.equal(requests[0].config.tools.some(t => 'googleSearch' in t), true);
    assert.equal(requests[1].config.tools.some(t => 'googleSearch' in t), false);
    assert.equal(requests[1].config.tools[0].functionDeclarations[0].name, 'rng_tool');
    assert.equal(requests[1].config.toolConfig.functionCallingConfig.mode, 'auto');
    assert.equal(res.grounding.fallback, true);
    assert.equal(res.toolCalls[0].function.name, 'rng_tool');
});

await test('Pipeline respeta toggle web_search, expone Grounding en debug full y loggea solo contadores sin secretos', async () => {
    const prevWebSearch = getWebSearch();
    const logs = [];
    const origLog = console.log;
    console.log = (...args) => {
        logs.push(args.map(String).join(' '));
        origLog(...args);
    };

    try {
        setWebSearch(true);
        const fakeOn = createFakeProvider([{
            content: '<MESSAGE><TEXT_CONTENT>Hoy estará despejado.</TEXT_CONTENT></MESSAGE>',
            usage: { promptTokens: 1500, completionTokens: 25, totalTokens: 1525, cachedTokens: 1000 },
            grounding: {
                queries: ['consulta secreta clima'],
                sources: [{ title: 'MeteoChile', uri: 'https://meteochile.gob.cl' }],
                fallback: false
            }
        }]);
        ChatProviderFactory.createProvider = () => fakeOn;
        const channel = createMockChannel({ history: [] });
        debugChannels.set(channel.id, 'full');

        try {
            const trigger = createMockMessage({ content: '<@lumi-bot-id> como esta el clima secreto', mentionsBot: true, channel });
            await handleMention(trigger);

            assert.equal(fakeOn.calls[0].options.webSearch, true);
            const debugMsg = channel.sent.find(m => m.content?.includes('**[DEBUG OUTPUT]**'));
            assert.ok(debugMsg?.content.includes('**Grounding**'), 'debug full debe incluir sección Grounding');
            assert.ok(debugMsg.content.includes('MeteoChile'), 'debug full debe incluir fuentes');

            const usageLog = logs.find(l => l.includes('[Agent] Usage'));
            assert.ok(usageLog, 'debe emitir log [Agent] Usage');
            assert.ok(usageLog.includes('webSearch=on groundingQueries=1 groundingSources=1 groundingFallbacks=0'), `log inesperado: ${usageLog}`);
            assert.equal(usageLog.includes('consulta secreta'), false, 'no debe loggear texto de queries');
            assert.equal(usageLog.includes('clima secreto'), false, 'no debe loggear texto del prompt');
        } finally {
            debugChannels.delete(channel.id);
        }

        setWebSearch(false);
        const fakeOff = createFakeProvider([{
            content: '<MESSAGE><TEXT_CONTENT>Respuesta sin búsqueda.</TEXT_CONTENT></MESSAGE>'
        }]);
        ChatProviderFactory.createProvider = () => fakeOff;
        const channelOff = createMockChannel({ history: [] });
        const triggerOff = createMockMessage({ content: '<@lumi-bot-id> hola', mentionsBot: true, channel: channelOff });
        await handleMention(triggerOff);
        assert.equal(fakeOff.calls[0].options.webSearch, false);
    } finally {
        console.log = origLog;
        setWebSearch(prevWebSearch);
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

// ============================================================================
// 11. RECENT ERRORS STORE & TOOL (LUMI-019)
// ============================================================================

await test('errorStore aplica evicción FIFO (30 entradas), orden descendente y redacción de secretos/PII', async () => {
    clearRecentErrors();
    try {
        for (let i = 1; i <= MAX_ENTRIES + 5; i++) {
            recordError({
                component: i % 2 === 0 ? 'tool' : 'agent',
                provider: 'Gemini',
                model: 'gemini-4-hydrogen',
                status: 503,
                category: 'overloaded',
                summary: `Error entry #${i}`
            });
        }
        assert.equal(getStoredErrorCount(), MAX_ENTRIES, 'no debe exceder MAX_ENTRIES');
        const latest = getRecentErrors({ limit: 15 });
        assert.equal(latest.length, 15, 'debe respetar el tope máximo de 15');
        assert.equal(latest[0].summary, `Error entry #${MAX_ENTRIES + 5}`, 'debe devolver el más reciente primero');
        assert.equal(latest[14].summary, `Error entry #${MAX_ENTRIES - 9}`);

        // Verificar redacción de secretos, colapso de líneas y truncado <= 240
        const secretPayload =
            'Failed calling https://api.klipy.com/v2/search?q=cat&key=SUPERSECRET123&token=TOK999&hm=HASH123\n' +
            'with AIzaSyAbCdEfGhIjKlMnOpQrStUvWxYz1234 gsk_abcdefghijklmnopqrstuvwx sk-proj-1234567890abcdefghij\n' +
            'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig x-goog-api-key: MYGOOGKEY123 ' +
            'MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0.AbCdEf.abcdefghijklmnopqrstuvwxyz123456 ' +
            'X'.repeat(300);
        const sanitized = sanitizeText(secretPayload);
        assert.equal(sanitized.includes('\n'), false, 'debe colapsar saltos de línea');
        assert.ok(sanitized.length <= MAX_SUMMARY_LENGTH, `debe truncar a <= ${MAX_SUMMARY_LENGTH} chars`);
        for (const leaked of ['SUPERSECRET123', 'TOK999', 'HASH123', 'AIzaSy', 'gsk_abcd', 'sk-proj-', 'eyJhbGci', 'MYGOOGKEY123', 'MTIzNDU2']) {
            assert.equal(sanitized.includes(leaked), false, `no debe filtrar secreto: ${leaked}`);
        }
        assert.ok(sanitized.includes('[REDACTED]'), 'debe incluir marcador [REDACTED]');

        // Verificar clasificación y unwrap de JSON anidado de @google/genai
        const nestedErr = new Error('{"error":{"code":429,"message":"Quota exceeded for key=AIzaSySecretKeyValue1234567890","status":"RESOURCE_EXHAUSTED"}}');
        const classified = classifyError(nestedErr);
        assert.equal(classified.status, 429);
        assert.equal(classified.category, 'rate_limit');
        assert.ok(classified.summary.includes('Quota exceeded'));
        assert.equal(classified.summary.includes('AIzaSy'), false);
    } finally {
        clearRecentErrors();
    }
});

await test('GeminiChatAdapter registra grounding_fallback 400 y fallos de media sin filtrar filename/URL', async () => {
    clearRecentErrors();
    const origFetch = globalThis.fetch;
    try {
        const adapter = new GeminiChatAdapter({ apiKey: 'test-key' });
        let calls = 0;
        adapter.client = {
            models: {
                generateContent: async () => {
                    calls++;
                    if (calls === 1) {
                        const err = new Error('{"error":{"code":400,"message":"Tool use with google_search and function_declarations is unsupported","status":"INVALID_ARGUMENT"}}');
                        err.status = 400;
                        throw err;
                    }
                    return { text: '<MESSAGE><TEXT_CONTENT>ok</TEXT_CONTENT></MESSAGE>', usageMetadata: {}, candidates: [] };
                }
            }
        };

        globalThis.fetch = async () => ({ ok: false, status: 404 });

        await adapter.complete([{
            role: 'user',
            content: 'mensaje privado del usuario',
            mediaAttachments: [{
                type: 'image',
                url: 'https://cdn.discordapp.com/attachments/1/2/secreto_privado.png?ex=aaa&is=bbb&hm=ccc',
                mimeType: 'image/png',
                filename: 'secreto_privado.png',
                size: 1234
            }]
        }], {
            model: 'gemini-3.5-flash-lite',
            tools: [{ function: { name: 'rng_tool', description: 'Roll', parameters: { type: 'object', properties: {} } } }],
            toolChoice: 'auto',
            webSearch: true
        });

        const errors = getRecentErrors({ limit: 10 });
        assert.equal(errors.length, 2, 'debe registrar fallo de imagen y grounding_fallback');
        const groundingErr = errors.find(e => e.category === 'grounding_fallback');
        const mediaErr = errors.find(e => e.component === 'media');
        assert.ok(groundingErr, 'debe registrar grounding_fallback');
        assert.equal(groundingErr.component, 'gemini');
        assert.equal(groundingErr.status, 400);
        assert.ok(mediaErr, 'debe registrar error de media');
        assert.equal(mediaErr.status, 404);
        assert.equal(mediaErr.summary.includes('secreto_privado.png'), false, 'no debe filtrar filename');
        assert.equal(mediaErr.summary.includes('cdn.discordapp.com'), false, 'no debe filtrar URL');
        assert.equal(mediaErr.summary.includes('mensaje privado'), false, 'no debe filtrar contenido del usuario');
    } finally {
        globalThis.fetch = origFetch;
        clearRecentErrors();
    }
});

await test('mentionHandler registra model_fallback sin duplicar, agent_error y tool_error (parse, throw, JSON error)', async () => {
    clearRecentErrors();
    try {
        // 1. Model fallback vía GeminiChatAdapter real (verifica no-duplicación)
        const realAdapter = new GeminiChatAdapter({ apiKey: 'test-key' });
        let geminiCalls = 0;
        realAdapter.client = {
            models: {
                generateContent: async ({ model }) => {
                    geminiCalls++;
                    if (geminiCalls === 1) {
                        const err = new Error('{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}');
                        err.status = 429;
                        throw err;
                    }
                    return {
                        text: '<MESSAGE><TEXT_CONTENT>Respondido con fallback</TEXT_CONTENT></MESSAGE>',
                        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
                        candidates: [],
                        model
                    };
                }
            }
        };
        ChatProviderFactory.createProvider = () => realAdapter;
        const ch1 = createMockChannel({ history: [] });
        await handleMention(createMockMessage({ content: '<@lumi-bot-id> hola secreto', mentionsBot: true, channel: ch1 }));

        const fallbackErrors = getRecentErrors({ limit: 10 });
        assert.equal(fallbackErrors.length, 1, 'no debe duplicar el 429 entre GeminiChatAdapter y mentionHandler');
        assert.equal(fallbackErrors[0].component, 'agent');
        assert.equal(fallbackErrors[0].category, 'model_fallback');
        assert.equal(fallbackErrors[0].provider, 'Gemini');
        assert.equal(fallbackErrors[0].status, 429);
        assert.equal(fallbackErrors[0].summary.includes('hola secreto'), false);

        // 2. Tool errors: invalid JSON args, unknown tool throw, and structured { error } return
        clearRecentErrors();
        const fakeToolErrors = createFakeProvider([
            {
                content: '',
                toolCalls: [
                    { id: 't1', function: { name: 'rng_tool', arguments: '{bad json "secret_arg":"nope"' } },
                    { id: 't2', function: { name: 'nonexistent_tool', arguments: '{"prompt":"secreto"}' } },
                    { id: 't3', function: { name: 'rng_tool', arguments: '{"action":"PICK","options":[]}' } }
                ]
            },
            {
                content: '<MESSAGE><TEXT_CONTENT>Listo</TEXT_CONTENT></MESSAGE>'
            }
        ]);
        ChatProviderFactory.createProvider = () => fakeToolErrors;
        const ch2 = createMockChannel({ history: [] });
        await handleMention(createMockMessage({ content: '<@lumi-bot-id> prueba tools', mentionsBot: true, channel: ch2 }));

        const toolErrors = getRecentErrors({ limit: 10, component: 'tool' });
        assert.equal(toolErrors.length, 3, 'debe registrar parse error, throw y retorno JSON { error }');
        for (const te of toolErrors) {
            assert.equal(te.category, 'tool_error');
            assert.equal(te.summary.includes('secret_arg'), false, 'no debe guardar argumentos del usuario');
            assert.equal(te.summary.includes('secreto'), false, 'no debe guardar argumentos del usuario');
        }

        // 3. Error irrecuperable del agente (401 no retryable)
        clearRecentErrors();
        const failingProvider = {
            complete: async () => {
                const err = new Error('Invalid API key AIzaSySecretKey123456789012345');
                err.status = 401;
                throw err;
            }
        };
        ChatProviderFactory.createProvider = () => failingProvider;
        const ch3 = createMockChannel({ history: [] });
        await handleMention(createMockMessage({ content: '<@lumi-bot-id> falla', mentionsBot: true, channel: ch3 }));

        const unrecErrors = getRecentErrors({ limit: 5, component: 'agent' });
        assert.equal(unrecErrors.length, 1);
        assert.equal(unrecErrors[0].category, 'agent_error');
        assert.equal(unrecErrors[0].status, 401);
        assert.equal(unrecErrors[0].summary.includes('AIzaSy'), false);
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
        clearRecentErrors();
    }
});

await test('mediaProcessor.summarizeYouTubeVideo registra fallo final sin filtrar la URL del video', async () => {
    clearRecentErrors();
    try {
        const fakeClient = {
            models: {
                generateContent: async () => {
                    const err = new Error('Service unavailable for https://youtube.com/watch?v=PrivateVid123&key=SECRETKEY999');
                    err.status = 503;
                    throw err;
                }
            }
        };
        await assert.rejects(
            () => summarizeYouTubeVideo('https://youtube.com/watch?v=PrivateVid123', {
                client: fakeClient,
                maxRetries: 2,
                retryDelayMs: () => 0
            })
        );

        const mediaErrors = getRecentErrors({ limit: 5, component: 'media' });
        assert.equal(mediaErrors.length, 1, 'debe registrar exactamente un fallo final tras agotar reintentos');
        assert.equal(mediaErrors[0].provider, 'Gemini');
        assert.equal(mediaErrors[0].model, 'gemini-3.5-flash-lite');
        assert.equal(mediaErrors[0].status, 503);
        assert.equal(mediaErrors[0].summary.includes('SECRETKEY999'), false, 'debe redactar secretos en query params');
        assert.equal(mediaErrors[0].summary.includes('PrivateVid123'), false, 'no debe filtrar la URL del video de YouTube');
    } finally {
        clearRecentErrors();
    }
});

await test('recent_errors_tool está registrado sin required, respeta clamping/filtros y funciona E2E en handleMention', async () => {
    clearRecentErrors();
    try {
        const defs = getToolDefinitions();
        const def = defs.find(d => d.function?.name === 'recent_errors_tool');
        assert.ok(def, 'recent_errors_tool debe estar registrado en registry.js');
        assert.equal('required' in def.function.parameters, false, 'no debe declarar required para compatibilidad multi-proveedor');

        // Estado vacío
        const emptyRes = JSON.parse(await executeTool('recent_errors_tool', {}));
        assert.equal(emptyRes.count, 0);
        assert.ok(emptyRes.note, 'debe incluir nota cuando no hay errores');

        // Componente inválido
        const invalidCompRes = JSON.parse(await executeTool('recent_errors_tool', { component: 'shell' }));
        assert.equal(invalidCompRes.count, 0);
        assert.ok(invalidCompRes.note.includes('Invalid component filter'));

        // Poblar y verificar clamping (<1 y >15) y filtro por component
        for (let i = 1; i <= 20; i++) {
            recordError({ component: i <= 18 ? 'agent' : 'gemini', summary: `Err ${i}`, status: 503 });
        }
        const clampedMax = JSON.parse(await executeTool('recent_errors_tool', { limit: 99 }));
        assert.equal(clampedMax.count, 15, 'limit > 15 debe clampearse a 15');
        const clampedMin = JSON.parse(await executeTool('recent_errors_tool', { limit: 0 }));
        assert.equal(clampedMin.count, 1, 'limit < 1 debe clampearse a 1');
        const filteredGemini = JSON.parse(await executeTool('recent_errors_tool', { component: 'gemini', limit: 10 }));
        assert.equal(filteredGemini.count, 2);
        assert.ok(filteredGemini.errors.every(e => e.component === 'gemini'));

        // Flujo E2E vía handleMention
        const fake = createFakeProvider([
            {
                content: '',
                toolCalls: [{ id: 'diag-1', function: { name: 'recent_errors_tool', arguments: '{"limit":2,"component":"gemini"}' } }]
            },
            {
                content: '<MESSAGE><TEXT_CONTENT>Hubo 2 errores recientes en Gemini.</TEXT_CONTENT></MESSAGE>'
            }
        ]);
        ChatProviderFactory.createProvider = () => fake;
        const channel = createMockChannel({ history: [] });
        await handleMention(createMockMessage({ content: '<@lumi-bot-id> que paso recien?', mentionsBot: true, channel }));

        assert.equal(fake.calls.length, 2, 'debe completar la llamada de tool y la respuesta final');
        const toolMsg = fake.calls[1].messages.find(m => m.role === 'tool' && m.name === 'recent_errors_tool');
        assert.ok(toolMsg, 'debe inyectar el resultado de recent_errors_tool en el historial del agente');
        const toolPayload = JSON.parse(toolMsg.content);
        assert.equal(toolPayload.count, 2);
        assert.equal(toolPayload.component, 'gemini');
        assert.ok(channel.sent.some(m => m.content?.includes('Hubo 2 errores recientes en Gemini.')));
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
        clearRecentErrors();
    }
});

await test('getSystemMessage documenta recent_errors_tool en el prefijo estático antes de personalidad y emojis (LUMI-017)', async () => {
    const prevPersonality = getPersonality();
    try {
        setPersonality('Regla dinámica temporal para test de prefijo.');

        const emojiItems = [{ name: 'pepe_test' }];
        const mockGuild = {
            id: 'guild-cache-test',
            emojis: {
                cache: {
                    size: emojiItems.length,
                    map: (fn) => emojiItems.map(fn)
                },
                fetch: async () => emojiItems
            }
        };

        const lumiPrompt = await getSystemMessage({ persona: 'lumi', guild: mockGuild });
        const lumiToolIdx = lumiPrompt.indexOf('recent_errors_tool');
        const lumiHeadingIdx = lumiPrompt.indexOf('## USO DE HERRAMIENTAS (GIFs)');
        const lumiPersIdx = lumiPrompt.indexOf('### REGLAS DE PERSONALIDAD ADICIONALES:');
        const lumiEmojiIdx = lumiPrompt.indexOf('## EMOJIS DISPONIBLES');
        assert.ok(lumiHeadingIdx > 0, 'debe preservar el encabezado de LUMI-017');
        assert.ok(lumiToolIdx > lumiHeadingIdx, 'recent_errors_tool debe estar dentro del bloque estático de herramientas');
        assert.ok(lumiToolIdx < lumiPersIdx, 'recent_errors_tool debe preceder a getPersonality()');
        assert.ok(lumiPersIdx < lumiEmojiIdx, 'getPersonality() debe preceder a emojis');

        const assistantPrompt = await getSystemMessage({ persona: 'assistant' });
        const asstToolIdx = assistantPrompt.indexOf('recent_errors_tool');
        const asstPersIdx = assistantPrompt.indexOf('### INSTRUCCIONES ADICIONALES DEL ADMINISTRADOR:');
        assert.ok(asstToolIdx > 0, 'assistant debe documentar recent_errors_tool');
        assert.ok(asstToolIdx < asstPersIdx, 'recent_errors_tool debe preceder a instrucciones dinámicas en assistant');
    } finally {
        setPersonality(prevPersonality);
    }
});

// ============================================================================
// 10. TURN FEEDBACK Y ERRORES USER-FACING (LUMI-020)
// ============================================================================

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

await test('turnFeedback: keep-alive de typing, tolerancia a fallos de API y parada limpia en finish()', async () => {
    assert.equal(DEFAULT_TYPING_INTERVAL_MS, 8000);
    assert.equal(DEFAULT_DELAYED_NOTICE_MS, 13000);
    assert.ok(DEFAULT_DELAYED_NOTICE_TEXT.length > 0);

    // 1. Múltiples ticks de typing y parada en finish()
    let typingTicks = 0;
    const channel = {
        sendTyping: async () => { typingTicks++; },
        send: async () => ({ delete: async () => {}, edit: async () => {} }),
    };
    const fb = createTurnFeedback(channel, { typingIntervalMs: 15, delayedNoticeMs: null });
    fb.start();
    assert.equal(typingTicks, 1, 'debe disparar sendTyping inmediatamente');
    await sleep(55);
    assert.ok(typingTicks >= 3, `debe mantener vivo typing en turnos largos (got ${typingTicks})`);
    await fb.finish();
    const countAtFinish = typingTicks;
    await sleep(40);
    assert.equal(typingTicks, countAtFinish, 'no debe seguir enviando typing después de finish()');

    // 2. Ignora errores síncronos y promesas rechazadas en sendTyping()
    let syncCalls = 0;
    const syncThrowChannel = {
        sendTyping: () => {
            syncCalls++;
            throw new Error('sync typing error');
        }
    };
    const fbSync = createTurnFeedback(syncThrowChannel, { typingIntervalMs: 15, delayedNoticeMs: null });
    fbSync.start();
    await sleep(35);
    await fbSync.finish();
    assert.ok(syncCalls >= 2, 'debe sobrevivir a throws síncronos en sendTyping');

    let rejectCalls = 0;
    const rejectChannel = {
        sendTyping: async () => {
            rejectCalls++;
            throw new Error('async typing error');
        }
    };
    const fbReject = createTurnFeedback(rejectChannel, { typingIntervalMs: 15, delayedNoticeMs: null });
    fbReject.start();
    await sleep(35);
    await fbReject.finish();
    assert.ok(rejectCalls >= 2, 'debe sobrevivir a rechazos asíncronos en sendTyping');
});

await test('turnFeedback: aviso temporal único, umbral de demora, edición única y limpieza ante race condition', async () => {
    // 1. Turno rápido: no envía aviso
    const fastSent = [];
    const fastChannel = {
        sendTyping: async () => {},
        send: async (text) => {
            fastSent.push(text);
            return { delete: async () => {}, edit: async () => {} };
        }
    };
    const fbFast = createTurnFeedback(fastChannel, { typingIntervalMs: 50, delayedNoticeMs: 80 });
    fbFast.start();
    await sleep(15);
    await fbFast.finish();
    await sleep(90);
    assert.equal(fastSent.length, 0, 'un turno rápido no debe publicar aviso temporal');

    // 2. Turno lento: emite exactamente un aviso y lo borra en finish()
    const events = [];
    const slowChannel = {
        sendTyping: async () => {},
        send: async (text) => {
            events.push({ type: 'send', text });
            return {
                edit: async (next) => events.push({ type: 'edit', text: next }),
                delete: async () => events.push({ type: 'delete' }),
            };
        }
    };
    const fbSlow = createTurnFeedback(slowChannel, { typingIntervalMs: 100, delayedNoticeMs: 20 });
    fbSlow.start();
    await sleep(50);
    await fbSlow.showNotice('Segundo estado');
    await fbSlow.finish();

    const sends = events.filter(e => e.type === 'send');
    const edits = events.filter(e => e.type === 'edit');
    const deletes = events.filter(e => e.type === 'delete');
    assert.equal(sends.length, 1, 'debe existir a lo sumo un mensaje de aviso temporal por turno');
    assert.equal(edits.length, 1, 'un segundo showNotice debe editar el aviso existente en vez de enviar otro');
    assert.equal(deletes.length, 1, 'finish() debe borrar el aviso temporal una única vez');

    // 3. Race condition: finish() se ejecuta mientras channel.send() sigue en vuelo
    let resolveSend;
    let deletedInFlight = 0;
    const racyChannel = {
        sendTyping: async () => {},
        send: () => new Promise(resolve => {
            resolveSend = () => resolve({
                delete: async () => { deletedInFlight++; },
                edit: async () => {},
            });
        })
    };
    const fbRace = createTurnFeedback(racyChannel, { typingIntervalMs: 100, delayedNoticeMs: null });
    fbRace.start();
    const showPromise = fbRace.showNotice('En vuelo...');
    const finishPromise = fbRace.finish();
    resolveSend();
    await Promise.all([showPromise, finishPromise]);
    assert.equal(deletedInFlight, 1, 'finish() debe esperar el envío en vuelo y borrar el aviso exactamente una vez');
});

await test('GeminiChatAdapter expone finishReason desde candidates[0].finishReason, promptFeedback.blockReason o null', async () => {
    const adapter = new GeminiChatAdapter({ apiKey: 'test-key' });

    const cases = [
        { raw: { text: 'ok', candidates: [{ finishReason: 'STOP' }], usageMetadata: {} }, expected: 'STOP' },
        { raw: { text: '', candidates: [{ finishReason: 'SAFETY' }], usageMetadata: {} }, expected: 'SAFETY' },
        { raw: { text: '', candidates: [{ finishReason: 'MAX_TOKENS' }], usageMetadata: {} }, expected: 'MAX_TOKENS' },
        { raw: { text: '', candidates: [], promptFeedback: { blockReason: 'PROHIBITED_CONTENT' }, usageMetadata: {} }, expected: 'PROHIBITED_CONTENT' },
        { raw: { text: 'ok', usageMetadata: {} }, expected: null },
    ];

    for (const c of cases) {
        adapter.client = {
            models: { generateContent: async () => c.raw }
        };
        const res = await adapter.complete([{ role: 'user', content: 'hola' }], { model: 'gemini-3.8-flash' });
        assert.equal(res.finishReason, c.expected, `finishReason esperado: ${c.expected}`);
    }
});

await test('formatUserFacingError mapea categorías y finishReasons sin filtrar secretos ni err.message', () => {
    const categories = [
        'rate_limit', 'overloaded', 'timeout', 'auth_error', 'invalid_request',
        'upstream_error', 'network_error', 'content_blocked', 'max_tokens',
        'empty_response', 'unknown_error'
    ];
    for (const category of categories) {
        const msg = formatUserFacingError({ category, status: 503, model: 'gemini-3.8-flash', message: 'RAW_SECRET_MSG' });
        assert.ok(msg.length > 10, `debe devolver mensaje legible para ${category}`);
        assert.equal(msg.includes('RAW_SECRET_MSG'), false, 'nunca debe incluir raw message');
        assert.equal(msg.includes('[debug:'), false, 'con debugMode=null no debe incluir sufijo debug');
    }

    for (const reason of BLOCKED_FINISH_REASONS) {
        const msg = formatUserFacingError({ category: 'empty_response', finishReason: reason });
        assert.ok(msg.includes('filtro de seguridad'), `finishReason ${reason} debe mapear a content_blocked`);
    }

    const maxTokMsg = formatUserFacingError({ category: 'empty_response', finishReason: 'MAX_TOKENS' });
    assert.ok(maxTokMsg.includes('límite máximo de longitud'));

    // debugMode = 'off' y null omiten sufijo; 'thoughts' y 'full' agregan metadata compacta redactada
    const offMsg = formatUserFacingError(
        { category: 'rate_limit', status: 429, model: 'gemini-4-hydrogen' },
        { debugMode: 'off' }
    );
    assert.equal(offMsg.includes('[debug:'), false, 'debugMode=off debe omitir detalles');

    const thoughtsMsg = formatUserFacingError(
        { category: 'rate_limit', status: 429, model: 'gemini-4-hydrogen?key=AIzaSySecretKey123456789012345' },
        { debugMode: 'thoughts' }
    );
    assert.ok(thoughtsMsg.includes('[debug: category=rate_limit | model='), 'debugMode=thoughts debe agregar metadata');
    assert.ok(thoughtsMsg.includes('status=429'));
    assert.equal(thoughtsMsg.includes('AIzaSySecretKey'), false, 'metadata debug debe redactar secretos');

    const fullMsg = formatUserFacingError(
        { category: 'content_blocked', finishReason: 'SAFETY', model: 'gemini-3.8-flash' },
        { debugMode: 'full' }
    );
    assert.ok(fullMsg.includes('[debug: category=content_blocked | finishReason=SAFETY | model=gemini-3.8-flash]'));
});

await test('Pipeline E2E: typing keep-alive, aviso temporal en turnos lentos y borrado antes de la respuesta final', async () => {
    const timeline = [];
    let typingCalls = 0;

    const channel = createMockChannel({ history: [] });
    channel.sendTyping = async () => {
        typingCalls++;
        timeline.push('typing');
    };
    channel.send = async (options) => {
        const payload = typeof options === 'string' ? { content: options } : options;
        channel.sent.push(payload);
        timeline.push(`send:${payload.content}`);
        return {
            id: `sent-${channel.sent.length}`,
            content: payload.content ?? '',
            author: botUser,
            delete: async () => { timeline.push(`delete:${payload.content}`); },
            edit: async (next) => { timeline.push(`edit:${next}`); },
        };
    };

    const slowProvider = {
        complete: async (messages, options) => {
            await sleep(70);
            return {
                content: '<MESSAGE><TEXT_CONTENT>Listo, acá está tu respuesta.</TEXT_CONTENT></MESSAGE>',
                toolCalls: null,
                finishReason: 'STOP',
                usage: null,
                provider: 'fake',
                model: options.model,
            };
        }
    };
    ChatProviderFactory.createProvider = () => slowProvider;

    try {
        const trigger = createMockMessage({ content: '<@lumi-bot-id> pensalo bien', mentionsBot: true, channel });
        await handleMention(trigger, {
            feedbackOptions: { typingIntervalMs: 20, delayedNoticeMs: 25 }
        });

        assert.ok(typingCalls >= 3, `debe refrescar typing durante turno lento (got ${typingCalls})`);
        const typingAtEnd = typingCalls;
        await sleep(50);
        assert.equal(typingCalls, typingAtEnd, 'typing debe detenerse antes de terminar handleMention');

        const noticeSendIdx = timeline.indexOf(`send:${DEFAULT_DELAYED_NOTICE_TEXT}`);
        const noticeDeleteIdx = timeline.indexOf(`delete:${DEFAULT_DELAYED_NOTICE_TEXT}`);
        const finalSendIdx = timeline.indexOf('send:Listo, acá está tu respuesta.');
        assert.ok(noticeSendIdx >= 0, 'debe enviar aviso temporal en turno lento');
        assert.ok(noticeDeleteIdx > noticeSendIdx, 'debe borrar el aviso temporal');
        assert.ok(finalSendIdx > noticeDeleteIdx, 'el aviso temporal debe borrarse ANTES de enviar la respuesta final');
        assert.equal(timeline.some(e => e.startsWith('edit:')), false, 'nunca debe editar el aviso temporal en la respuesta final');
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

await test('Pipeline E2E: typing se detiene en salida temprana por adjunto inválido', async () => {
    let typingCalls = 0;
    const channel = createMockChannel({ history: [] });
    channel.sendTyping = async () => { typingCalls++; };

    const trigger = createMockMessage({
        content: '<@lumi-bot-id> mira este pdf',
        mentionsBot: true,
        attachments: [{ contentType: 'application/pdf', name: 'doc.pdf', url: 'http://cdn/doc.pdf', size: 1000 }],
        channel
    });

    await handleMention(trigger, { feedbackOptions: { typingIntervalMs: 15, delayedNoticeMs: 20 } });
    const countAfter = typingCalls;
    await sleep(50);
    assert.equal(typingCalls, countAfter, 'typing debe detenerse al rechazar adjunto inválido');
    assert.equal(channel.sent.length, 1, 'solo debe enviar el rechazo de adjunto sin aviso temporal');
});

await test('Pipeline E2E: migración de aviso de YouTube (éxito y fallo) usa un único aviso temporal y lo borra antes de responder', async () => {
    // 1. Éxito con LLM lento (no debe duplicar aviso)
    const timelineOk = [];
    const channelOk = createMockChannel({ history: [] });
    channelOk.send = async (options) => {
        const payload = typeof options === 'string' ? { content: options } : options;
        channelOk.sent.push(payload);
        timelineOk.push(`send:${payload.content}`);
        return {
            id: `sent-${channelOk.sent.length}`,
            content: payload.content ?? '',
            delete: async () => { timelineOk.push(`delete:${payload.content}`); },
            edit: async (next) => { timelineOk.push(`edit:${next}`); },
        };
    };

    const providerOk = {
        complete: async (messages, options) => {
            await sleep(45);
            return {
                content: '<MESSAGE><TEXT_CONTENT>El video trata de gatitos.</TEXT_CONTENT></MESSAGE>',
                toolCalls: null,
                finishReason: 'STOP',
                provider: 'fake',
                model: options.model,
            };
        }
    };
    ChatProviderFactory.createProvider = () => providerOk;

    try {
        const triggerOk = createMockMessage({
            content: '<@lumi-bot-id> mira https://youtu.be/dQw4w9WgXcQ',
            mentionsBot: true,
            channel: channelOk
        });
        await handleMention(triggerOk, {
            feedbackOptions: { typingIntervalMs: 20, delayedNoticeMs: 15 },
            summarizeVideo: async () => 'Video corto sobre gatitos jugando.'
        });

        const ytNotice = '👀 **Estoy viendo el video...** dame unos segundos.';
        assert.equal(channelOk.sent.filter(m => m.content === ytNotice).length, 1, 'debe publicar el aviso de YouTube');
        assert.equal(channelOk.sent.filter(m => m.content === DEFAULT_DELAYED_NOTICE_TEXT).length, 0, 'no debe publicar un segundo aviso temporal');
        assert.ok(timelineOk.indexOf(`delete:${ytNotice}`) < timelineOk.indexOf('send:El video trata de gatitos.'), 'debe borrar el aviso de YouTube antes de la respuesta final');

        // 2. Fallo al resumir video: borra el aviso y deja que Lumi responda con la nota de fallback
        const timelineFail = [];
        const channelFail = createMockChannel({ history: [] });
        channelFail.send = async (options) => {
            const payload = typeof options === 'string' ? { content: options } : options;
            channelFail.sent.push(payload);
            timelineFail.push(`send:${payload.content}`);
            return {
                id: `sent-${channelFail.sent.length}`,
                content: payload.content ?? '',
                delete: async () => { timelineFail.push(`delete:${payload.content}`); },
                edit: async (next) => { timelineFail.push(`edit:${next}`); },
            };
        };

        let capturedMessages = null;
        ChatProviderFactory.createProvider = () => ({
            complete: async (messages, options) => {
                capturedMessages = messages;
                return {
                    content: '<MESSAGE><TEXT_CONTENT>No pude ver el video, pero decime de qué trata.</TEXT_CONTENT></MESSAGE>',
                    toolCalls: null,
                    finishReason: 'STOP',
                    provider: 'fake',
                    model: options.model,
                };
            }
        });

        const triggerFail = createMockMessage({
            content: '<@lumi-bot-id> mira https://youtu.be/dQw4w9WgXcQ',
            mentionsBot: true,
            channel: channelFail
        });
        await handleMention(triggerFail, {
            feedbackOptions: { typingIntervalMs: 20, delayedNoticeMs: 50 },
            summarizeVideo: async () => { throw new Error('YouTube 503'); }
        });

        assert.equal(timelineFail.some(e => e.startsWith('edit:')), false, 'no debe dejar un aviso editado permanente al fallar el video');
        assert.ok(timelineFail.indexOf(`delete:${ytNotice}`) < timelineFail.indexOf('send:No pude ver el video, pero decime de qué trata.'));
        assert.ok(capturedMessages.some(m => m.content?.includes('no pudo procesar el video')), 'debe pasar la nota de fallback al modelo');
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
    }
});

await test('Pipeline E2E: elimina fallos silenciosos en fallbacks agotados, errores irrecuperables, finishReasons vacíos, NULL y excepciones', async () => {
    clearRecentErrors();
    const scenarios = [
        {
            name: '429 fallbacks agotados',
            provider: {
                complete: async () => {
                    const e = new Error('429 RESOURCE_EXHAUSTED key=AIzaSySecretKey123456789012345');
                    e.status = 429;
                    throw e;
                }
            },
            expectSubstring: 'límite de uso',
            forbid: ['RESOURCE_EXHAUSTED', 'AIzaSySecretKey'],
        },
        {
            name: '503 fallbacks agotados',
            provider: {
                complete: async () => {
                    const e = new Error('503 Service Overloaded secret-503');
                    e.status = 503;
                    throw e;
                }
            },
            expectSubstring: 'mucha demanda',
            forbid: ['secret-503'],
        },
        {
            name: '504 timeout fallbacks agotados',
            provider: {
                complete: async () => {
                    const e = new Error('504 DEADLINE_EXCEEDED secret-timeout');
                    e.status = 504;
                    throw e;
                }
            },
            expectSubstring: 'tiempo de espera',
            forbid: ['DEADLINE_EXCEEDED', 'secret-timeout'],
        },
        {
            name: '401 auth error',
            provider: {
                complete: async () => {
                    const e = new Error('Invalid API key AIzaSySecretKey123456789012345');
                    e.status = 401;
                    throw e;
                }
            },
            expectSubstring: 'autenticación',
            forbid: ['Invalid API key', 'AIzaSySecretKey'],
        },
        {
            name: '500 upstream error',
            provider: {
                complete: async () => {
                    const e = new Error('Internal Server Error stack-trace-leak');
                    e.status = 500;
                    throw e;
                }
            },
            expectSubstring: 'error temporal',
            forbid: ['stack-trace-leak'],
        },
        {
            name: 'network error',
            provider: {
                complete: async () => {
                    const e = new Error('fetch failed ECONNREFUSED internal-host');
                    e.code = 'ECONNREFUSED';
                    throw e;
                }
            },
            expectSubstring: 'problema de conexión',
            forbid: ['internal-host'],
        },
        {
            name: 'empty SAFETY',
            provider: {
                complete: async (_, opts) => ({ content: '', toolCalls: [], finishReason: 'SAFETY', model: opts.model })
            },
            expectSubstring: 'filtro de seguridad',
            forbid: [],
        },
        {
            name: 'empty RECITATION',
            provider: {
                complete: async (_, opts) => ({ content: '', toolCalls: [], finishReason: 'RECITATION', model: opts.model })
            },
            expectSubstring: 'filtro de seguridad',
            forbid: [],
        },
        {
            name: 'empty PROHIBITED_CONTENT',
            provider: {
                complete: async (_, opts) => ({ content: '', toolCalls: [], finishReason: 'PROHIBITED_CONTENT', model: opts.model })
            },
            expectSubstring: 'filtro de seguridad',
            forbid: [],
        },
        {
            name: 'empty MAX_TOKENS',
            provider: {
                complete: async (_, opts) => ({ content: '', toolCalls: [], finishReason: 'MAX_TOKENS', model: opts.model })
            },
            expectSubstring: 'límite máximo de longitud',
            forbid: [],
        },
        {
            name: 'empty generic',
            provider: {
                complete: async (_, opts) => ({ content: '', toolCalls: [], finishReason: null, model: opts.model })
            },
            expectSubstring: 'respuesta vacía',
            forbid: [],
        },
        {
            name: 'NULL-only TEXT_CONTENT sin adjunto ni reacción',
            provider: {
                complete: async (_, opts) => ({
                    content: '<MESSAGE><TEXT_CONTENT>NULL</TEXT_CONTENT></MESSAGE>',
                    toolCalls: [],
                    finishReason: 'STOP',
                    model: opts.model
                })
            },
            expectSubstring: 'respuesta vacía',
            forbid: ['NULL'],
        },
    ];

    try {
        for (const s of scenarios) {
            ChatProviderFactory.createProvider = () => s.provider;
            let typingCalls = 0;
            const channel = createMockChannel({ history: [] });
            channel.sendTyping = async () => { typingCalls++; };
            const trigger = createMockMessage({ content: '<@lumi-bot-id> prueba', mentionsBot: true, channel });

            await handleMention(trigger, { feedbackOptions: { typingIntervalMs: 15, delayedNoticeMs: 500 } });
            const typingAtEnd = typingCalls;
            await sleep(30);
            assert.equal(typingCalls, typingAtEnd, `[${s.name}] typing debe detenerse al fallar`);

            assert.equal(channel.sent.length, 1, `[${s.name}] debe enviar exactamente 1 mensaje de error`);
            const text = channel.sent[0].content;
            assert.ok(text.includes(s.expectSubstring), `[${s.name}] texto "${text}" debe incluir "${s.expectSubstring}"`);
            assert.equal(text.includes('[debug:'), false, `[${s.name}] sin debugMode no debe incluir sufijo debug`);
            for (const forbidden of s.forbid) {
                assert.equal(text.includes(forbidden), false, `[${s.name}] no debe filtrar "${forbidden}"`);
            }
        }

        // Excepción inesperada en el pipeline (catch externo de handleMention) en modo normal y modo debug
        ChatProviderFactory.createProvider = () => {
            throw new Error('Unexpected crash Bearer super-secret-token-123456');
        };
        const unexpectedChannel = createMockChannel({ history: [] });
        unexpectedChannel.id = 'unexpected-debug-test';
        const triggerCrash = createMockMessage({ content: '<@lumi-bot-id> boom', mentionsBot: true, channel: unexpectedChannel });
        await handleMention(triggerCrash, { feedbackOptions: { typingIntervalMs: 15, delayedNoticeMs: 500 } });
        assert.equal(unexpectedChannel.sent.length, 1);
        assert.equal(unexpectedChannel.sent[0].content.includes('super-secret-token'), false);
        assert.equal(unexpectedChannel.sent[0].content.includes('Unexpected crash'), false);
        assert.equal(unexpectedChannel.sent[0].content.includes('[debug:'), false);

        // Con debugMode = 'thoughts': agrega sufijo compacto redactado, sigue sin filtrar err.message
        debugChannels.set(unexpectedChannel.id, 'thoughts');
        unexpectedChannel.sent.length = 0;
        await handleMention(triggerCrash, { feedbackOptions: { typingIntervalMs: 15, delayedNoticeMs: 500 } });
        assert.equal(unexpectedChannel.sent.length, 1);
        assert.equal(unexpectedChannel.sent[0].content.includes('super-secret-token'), false, 'debug mode tampoco debe filtrar err.message');
        assert.equal(unexpectedChannel.sent[0].content.includes('Unexpected crash'), false, 'debug mode tampoco debe filtrar err.message');
        assert.ok(unexpectedChannel.sent[0].content.includes('[debug: category=unknown_error'), 'debug mode debe incluir metadata compacta');
    } finally {
        debugChannels.delete('unexpected-debug-test');
        ChatProviderFactory.createProvider = realCreateProvider;
        clearRecentErrors();
    }
});

await test('Pipeline E2E: turnos degradados exitosos (model fallback, grounding fallback, tool error recuperado) permanecen silenciosos', async () => {
    clearRecentErrors();
    try {
        // 1. Model fallback recuperado + grounding fallback + tool error recuperado en el mismo turno
        let calls = 0;
        const degradedProvider = {
            complete: async (messages, options) => {
                calls++;
                if (calls === 1) {
                    const err = new Error('503 overloaded');
                    err.status = 503;
                    throw err;
                }
                if (calls === 2) {
                    return {
                        content: '',
                        toolCalls: [{ id: 'tc-err', function: { name: 'nonexistent_tool', arguments: '{}' } }],
                        grounding: { queries: [], sources: [], fallback: true },
                        finishReason: 'STOP',
                        provider: 'Gemini',
                        model: options.model,
                    };
                }
                return {
                    content: '<MESSAGE><TEXT_CONTENT>Todo resuelto sin avisos de error.</TEXT_CONTENT></MESSAGE>',
                    toolCalls: [],
                    grounding: { queries: [], sources: [], fallback: false },
                    finishReason: 'STOP',
                    provider: 'Gemini',
                    model: options.model,
                };
            }
        };
        ChatProviderFactory.createProvider = () => degradedProvider;

        const channel = createMockChannel({ history: [] });
        const trigger = createMockMessage({ content: '<@lumi-bot-id> probando recuperacion', mentionsBot: true, channel });
        await handleMention(trigger);

        assert.equal(channel.sent.length, 1, 'solo debe enviar la respuesta normal');
        assert.equal(channel.sent[0].content, 'Todo resuelto sin avisos de error.');
    } finally {
        ChatProviderFactory.createProvider = realCreateProvider;
        clearRecentErrors();
    }
});

// ============================================================================
// RESUMEN
// ============================================================================

console.log(`\n${passed} pruebas OK, ${failed} fallidas`);
process.exit(failed > 0 ? 1 : 0);
