/**
 * Mention Handler - Único punto de entrada del bot conversacional.
 *
 * Pipeline: mención -> contexto leído de Discord -> agente (con tools) -> respuesta.
 * No hay decision agent ni modos aleatorios: la mención ES la decisión de responder.
 */
import { ChatProviderFactory } from '../services/ai/ChatProviderFactory.js';
import { getSystemMessage, getAgentParams } from '../utils/agentManager.js';
import { buildConversationContext, renderHistory, extractMedia } from '../utils/contextBuilder.js';
import { getToolDefinitions, executeTool } from '../utils/tools/registry.js';
import { getConfig, getContextLimit, getWebSearch } from '../utils/configStore.js';
import { getDebugMode } from '../commands/debug.js';
import { parseAIResponse } from './message/responseParser.js';
import { sendTextMessage, sendReactions, sendDebugOutput } from './message/messageSender.js';
import { summarizeYouTubeVideo, validateImageAttachment } from '../services/media/mediaProcessor.js';
import { recordError, classifyError } from '../utils/errorStore.js';
import { createTurnFeedback } from '../utils/turnFeedback.js';
import { formatUserFacingError, BLOCKED_FINISH_REASONS } from '../utils/userFacingErrors.js';

const MAX_TOOL_ITERATIONS = 10;

// Modelos de respaldo si el principal se queda sin cuota o está sobrecargado
const FALLBACK_MODELS = ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];

function resolveProviderName(provider, finalProvider = '') {
    if (finalProvider) return finalProvider;
    const ctorName = provider?.constructor?.name || '';
    if (ctorName === 'GeminiChatAdapter') return 'Gemini';
    if (ctorName === 'GroqChatAdapter') return 'Groq';
    if (ctorName === 'MistralChatAdapter') return 'Mistral';
    const configured = (getConfig().provider || process.env.CHAT_PROVIDER || '').trim().toLowerCase();
    if (configured === 'gemini') return 'Gemini';
    if (configured === 'groq') return 'Groq';
    if (configured === 'mistral') return 'Mistral';
    return configured || null;
}

// ============================================================================
// DEBUG
// ============================================================================

function wrapText(text, width = 100) {
    if (!text) return '';
    return text.split('\n').map(line => {
        if (line.length <= width) return line;
        const words = line.split(' ');
        let result = '', currentLine = words[0];
        for (let i = 1; i < words.length; i++) {
            if ((currentLine + ' ' + words[i]).length <= width) {
                currentLine += ' ' + words[i];
            } else {
                result += currentLine + '\n';
                currentLine = words[i];
            }
        }
        return result + currentLine;
    }).join('\n');
}

async function sendDebugAttachment(channel, label, content, replyTo = null) {
    const buffer = Buffer.from('﻿' + wrapText(content), 'utf-8');
    const options = {
        content: `**[${label}]**`,
        files: [{ attachment: buffer, name: `${label.toLowerCase().replace(/\s+/g, '-')}-${Date.now()}.txt` }]
    };
    if (replyTo) options.reply = { messageReference: replyTo };
    try {
        await channel.send(options);
    } catch (err) {
        console.error(`Failed to send ${label} debug:`, err);
    }
}

async function sendResponseDebug(debugMode, channel, message, rawResponse, metadata = {}) {
    if (debugMode === 'full') {
        let metaInfo = '';
        if (metadata.usage) {
            const cachedTokens = metadata.usage.cachedTokens || 0;
            const cacheHitPct = metadata.usage.promptTokens > 0
                ? Math.round((cachedTokens / metadata.usage.promptTokens) * 100)
                : 0;
            metaInfo += `\n**Meta Info**\n`;
            metaInfo += `Provider: \`${metadata.provider || 'Unknown'}\` | Model: \`${metadata.model || 'Unknown'}\`\n`;
            metaInfo += `Tokens: Prompt: ${metadata.usage.promptTokens} (Cached: ${cachedTokens}, ${cacheHitPct}%), Completion: ${metadata.usage.completionTokens}, Total: ${metadata.usage.totalTokens}`;
        }
        if (metadata.grounding && (metadata.grounding.queries?.length > 0 || metadata.grounding.sources?.length > 0)) {
            const queriesText = (metadata.grounding.queries || []).slice(0, 5).join(' | ');
            const sourcesText = (metadata.grounding.sources || [])
                .slice(0, 5)
                .map(s => (s.uri ? `${s.title || s.uri} (<${s.uri}>)` : s.title))
                .filter(Boolean)
                .join('\n- ');
            let groundingInfo = `\n**Grounding**\n`;
            if (queriesText) groundingInfo += `Queries: ${queriesText}\n`;
            if (sourcesText) groundingInfo += `Sources:\n- ${sourcesText}`;
            if (groundingInfo.length > 900) {
                groundingInfo = groundingInfo.slice(0, 897) + '...';
            }
            metaInfo += groundingInfo;
        }
        await sendDebugOutput(channel, rawResponse, metaInfo);
    } else if (debugMode === 'thoughts') {
        const thought = rawResponse.match(/<THOUGHT>([\s\S]*?)<\/THOUGHT>/i);
        if (thought) await sendDebugAttachment(channel, '💭 THOUGHT', thought[1].trim(), message.id);
    }
}

// ============================================================================
// AGENTE
// ============================================================================

function classifyEmptyResponse(finishReason, model) {
    const normalizedReason = typeof finishReason === 'string' && finishReason.trim()
        ? finishReason.trim().toUpperCase()
        : null;

    if (normalizedReason && BLOCKED_FINISH_REASONS.has(normalizedReason)) {
        return {
            category: 'content_blocked',
            finishReason: normalizedReason,
            status: null,
            model: model || null,
        };
    }

    if (normalizedReason === 'MAX_TOKENS') {
        return {
            category: 'max_tokens',
            finishReason: normalizedReason,
            status: null,
            model: model || null,
        };
    }

    return {
        category: 'empty_response',
        finishReason: normalizedReason,
        status: null,
        model: model || null,
    };
}

function isDeliverableText(output) {
    const text = typeof output?.text_content === 'string' ? output.text_content.trim() : '';
    return Boolean(text && text !== 'NULL');
}

function hasDeliverableOutput(parsed) {
    if (!parsed || !Array.isArray(parsed.messages)) return false;
    return parsed.messages.some(output =>
        isDeliverableText(output) || Boolean(output?.attachment) || Boolean(output?.reaction)
    );
}

/**
 * Llama al modelo con soporte de tools, iterando hasta que devuelva una respuesta final.
 * @param {Array<Object>} history - Historial de conversación
 * @param {Object} context - Contexto para el system prompt { channel, guild, client }
 * @returns {Promise<{response: string, failure: Object|null, trace: Array, usage: Object, grounding: Object, provider: string, model: string}>}
 */
async function callAgent(history, context = {}) {
    const provider = ChatProviderFactory.createProvider();
    const messages = [
        { role: 'system', content: await getSystemMessage(context) },
        ...history
    ];

    const params = getAgentParams();
    const tools = getToolDefinitions();

    const primaryModel = context.model || getConfig().model;
    const webSearch = context.webSearch !== undefined ? Boolean(context.webSearch) : getWebSearch();
    const models = [primaryModel, ...FALLBACK_MODELS.filter(m => m !== primaryModel)];
    let modelIndex = 0;

    const usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, cachedTokens: 0 };
    const grounding = { queries: [], sources: [], fallbackCount: 0 };
    const seenQueries = new Set();
    const seenSources = new Set();
    let finalContent = '';
    let finalProvider = '';
    let finalModel = '';
    let failure = null;
    let lastFinishReason = null;
    let iterations = 0;

    while (iterations < MAX_TOOL_ITERATIONS) {
        iterations++;
        const currentModel = models[modelIndex];

        try {
            console.log(`[Agent] Iteración ${iterations} con modelo ${currentModel}${modelIndex > 0 ? ' (fallback)' : ''}`);
            const response = await provider.complete(messages, {
                model: currentModel,
                tools,
                toolChoice: 'auto',
                webSearch,
                temperature: params.temperature,
                presencePenalty: params.presence_penalty,
                frequencyPenalty: params.frequency_penalty
            });

            const { content, toolCalls } = response;
            lastFinishReason = response.finishReason || null;

            if (response.usage) {
                usage.promptTokens += response.usage.promptTokens || 0;
                usage.completionTokens += response.usage.completionTokens || 0;
                usage.totalTokens += response.usage.totalTokens || 0;
                usage.cachedTokens += response.usage.cachedTokens || 0;
            }
            if (response.grounding) {
                for (const query of response.grounding.queries || []) {
                    if (query && !seenQueries.has(query)) {
                        seenQueries.add(query);
                        grounding.queries.push(query);
                    }
                }
                for (const source of response.grounding.sources || []) {
                    const key = source?.uri || source?.title;
                    if (key && !seenSources.has(key)) {
                        seenSources.add(key);
                        grounding.sources.push(source);
                    }
                }
                if (response.grounding.fallback) {
                    grounding.fallbackCount++;
                }
            }
            finalProvider = response.provider || finalProvider;
            finalModel = response.model || finalModel;

            if (!content && (!toolCalls || toolCalls.length === 0)) {
                console.warn('[Agent] Respuesta vacía y sin tool calls. Cortando el loop.');
                failure = classifyEmptyResponse(lastFinishReason, response.model || currentModel);
                break;
            }

            const assistantMessage = { role: 'assistant', content };
            if (toolCalls?.length > 0) assistantMessage.toolCalls = toolCalls;
            messages.push(assistantMessage);

            if (!toolCalls || toolCalls.length === 0) {
                finalContent = content;
                failure = null;
                break;
            }

            for (const toolCall of toolCalls) {
                const name = toolCall.function.name;
                let args = {};
                let argsParseFailed = false;
                try {
                    args = JSON.parse(toolCall.function.arguments);
                } catch (err) {
                    console.error(`[Tool] Argumentos inválidos para ${name}:`, err.message);
                    argsParseFailed = true;
                    recordError({
                        component: 'tool',
                        provider: null,
                        model: currentModel,
                        status: null,
                        category: 'tool_error',
                        summary: `Tool ${name} received invalid JSON arguments`
                    });
                    args = { error: 'Invalid JSON arguments' };
                }

                console.log(`[Tool] Ejecutando ${name}`, args);
                let result;
                let toolThrew = false;
                try {
                    result = await executeTool(name, args);
                } catch (err) {
                    toolThrew = true;
                    console.error(`[Tool] Error ejecutando ${name}:`, err);
                    const info = classifyError(err);
                    recordError({
                        component: 'tool',
                        provider: null,
                        model: currentModel,
                        status: info.status,
                        category: 'tool_error',
                        summary: `Tool ${name} threw an error: ${info.summary}`
                    });
                    result = JSON.stringify({ error: err.message });
                }

                if (!toolThrew && !argsParseFailed && typeof result === 'string') {
                    try {
                        const parsedResult = JSON.parse(result);
                        if (parsedResult && typeof parsedResult === 'object' && parsedResult.error) {
                            const status = Number.isInteger(parsedResult.status) ? parsedResult.status : null;
                            const detail = parsedResult.details ? `: ${parsedResult.details}` : '';
                            recordError({
                                component: 'tool',
                                provider: parsedResult.provider || null,
                                model: currentModel,
                                status,
                                category: 'tool_error',
                                summary: `Tool ${name} returned error (${parsedResult.error})${detail}`
                            });
                        }
                    } catch {
                        if (/^(?:Failed to |Error:)/i.test(result)) {
                            recordError({
                                component: 'tool',
                                provider: null,
                                model: currentModel,
                                status: null,
                                category: 'tool_error',
                                summary: `Tool ${name} failed: ${result}`
                            });
                        }
                    }
                }

                messages.push({ role: 'tool', name, content: result, toolCallId: toolCall.id });
            }

        } catch (error) {
            if (shouldFallback(error) && modelIndex < models.length - 1) {
                const nextModel = models[modelIndex + 1];
                console.warn(`[Agent] ${models[modelIndex]} no disponible (${error.message}), probando ${nextModel}`);
                const info = classifyError(error);
                recordError({
                    component: 'agent',
                    provider: resolveProviderName(provider, finalProvider),
                    model: currentModel,
                    status: info.status,
                    category: 'model_fallback',
                    summary: `Model ${currentModel} failed (${info.status ?? info.category}); fell back to ${nextModel}: ${info.summary}`
                });
                modelIndex++;
                iterations--; // reintentar esta iteración con el modelo de respaldo
                continue;
            }
            console.error('[Agent] Error irrecuperable:', error);
            const info = classifyError(error);
            recordError({
                component: 'agent',
                provider: resolveProviderName(provider, finalProvider),
                model: currentModel,
                status: info.status,
                category: 'agent_error',
                summary: `Unrecoverable error on ${currentModel} (${info.category}): ${info.summary}`
            });
            failure = {
                category: info.category,
                finishReason: null,
                status: info.status,
                model: currentModel,
            };
            break;
        }
    }

    if (!finalContent && !failure) {
        failure = classifyEmptyResponse(lastFinishReason, finalModel || primaryModel);
    }

    const cacheHitPct = usage.promptTokens > 0
        ? Math.round((usage.cachedTokens / usage.promptTokens) * 100)
        : 0;
    console.log(
        `[Agent] Usage provider=${finalProvider || 'unknown'} model=${finalModel || primaryModel} ` +
        `prompt=${usage.promptTokens} cached=${usage.cachedTokens} (${cacheHitPct}%) ` +
        `completion=${usage.completionTokens} total=${usage.totalTokens} iterations=${iterations} ` +
        `webSearch=${webSearch ? 'on' : 'off'} groundingQueries=${grounding.queries.length} ` +
        `groundingSources=${grounding.sources.length} groundingFallbacks=${grounding.fallbackCount}`
    );

    return { response: finalContent || '', failure, trace: messages, usage, grounding, provider: finalProvider, model: finalModel };
}

/**
 * Decide si un error justifica cambiar de modelo (cuota agotada o servicio saturado).
 */
function shouldFallback(error) {
    const status = error?.status || error?.httpStatus;
    const message = (error?.message || '').toLowerCase();
    return status === 429 || status === 503 || status === 504
        || error?.name === 'AbortError'
        || error?.code === 'ETIMEDOUT'
        || message.includes('resource_exhausted')
        || message.includes('"code":429')
        || message.includes('"code":503')
        || message.includes('"code":504')
        || message.includes('deadline_exceeded')
        || message.includes('timeout')
        || message.includes('abort')
        || message.includes('quota')
        || message.includes('high demand')
        || message.includes('overloaded');
}

// ============================================================================
// MEDIA
// ============================================================================

/**
 * Si la mención trae un video de YouTube, lo resume antes de responder.
 * Avisa en el canal usando el controlador de turnFeedback para mantener un
 * único aviso temporal limpio por turno.
 * @returns {Promise<string>} Nota para inyectar en el prompt (vacía si no aplica)
 */
async function resolveVideoContext(message, feedback, summarizeVideoFn = summarizeYouTubeVideo) {
    const video = extractMedia(message)?.find(m => m.type === 'youtube');
    if (!video) return '';

    await feedback?.showNotice('👀 **Estoy viendo el video...** dame unos segundos.');

    try {
        const summary = await summarizeVideoFn(video.url);
        return `[Resumen automático del video ${video.url}, extraído por el sistema]:\n${summary}`;
    } catch (err) {
        console.error('[Media] No se pudo resumir el video:', err.message);
        return `[El sistema no pudo procesar el video ${video.url}. Dile al usuario que no pudiste verlo.]`;
    }
}

// ============================================================================
// ENTRADA PRINCIPAL
// ============================================================================

const AUDIO_MIMES = new Set([
    'audio/wav', 'audio/mp3', 'audio/mpeg', 'audio/aiff',
    'audio/aac', 'audio/ogg', 'audio/flac', 'audio/webm'
]);

function isAudioAttachment(attachment) {
    if (!attachment) return false;
    const mime = (attachment.contentType || attachment.mimeType || '').split(';')[0].trim().toLowerCase();
    if (AUDIO_MIMES.has(mime) || mime.startsWith('audio/')) return true;
    const ext = (attachment.name || attachment.filename || '').split('.').pop()?.toLowerCase();
    return ['ogg', 'mp3', 'wav', 'flac', 'aac', 'm4a', 'webm'].includes(ext);
}

/**
 * Extrae adjuntos candidatos para validación de imagen desde el mensaje o el mensaje citado.
 * Si el mensaje que invoca tiene adjuntos no-audio, se procesan esos.
 * Si no tiene y es una respuesta a otro mensaje, se procesan los del citado.
 * @param {import('discord.js').Message} message
 * @returns {Promise<Array<Object>>}
 */
async function extractCandidateAttachments(message) {
    const fromMessage = [];
    if (message.attachments && message.attachments.size > 0) {
        for (const [, att] of message.attachments) {
            if (!isAudioAttachment(att)) {
                fromMessage.push(att);
            }
        }
    }

    if (fromMessage.length > 0) {
        return fromMessage;
    }

    if (message.reference?.messageId && typeof message.fetchReference === 'function') {
        try {
            const referenced = await message.fetchReference();
            if (referenced?.attachments && referenced.attachments.size > 0) {
                const fromReferenced = [];
                for (const [, att] of referenced.attachments) {
                    if (!isAudioAttachment(att)) {
                        fromReferenced.push(att);
                    }
                }
                return fromReferenced;
            }
        } catch (err) {
            console.warn('[MentionHandler] No se pudo obtener el mensaje citado:', err.message);
        }
    }

    return [];
}

/**
 * Responde a una mención directa al bot.
 * @param {import('discord.js').Message} message - Mensaje que mencionó al bot
 * @param {Object} [options] - Opciones internas/testing (feedbackOptions, summarizeVideo)
 */
export async function handleMention(message, options = {}) {
    const channel = message.channel;
    const debugMode = getDebugMode(channel.id);
    const feedback = createTurnFeedback(channel, options.feedbackOptions);
    const summarizeVideoFn = options.summarizeVideo || summarizeYouTubeVideo;

    console.log(`[Mention] ${message.author?.username} en #${channel.name ?? channel.id}`);

    const promptContext = {
        channel,
        guild: channel.guild,
        client: message.client,
        model: getConfig().model
    };

    // Indicador de "escribiendo..." con keep-alive y aviso temporal de turno
    feedback.start();

    try {
        // Validar y normalizar adjuntos de imagen antes de llamar al agente
        const candidateAttachments = await extractCandidateAttachments(message);
        const validImageMedia = [];

        for (const att of candidateAttachments) {
            const validation = validateImageAttachment(att);
            if (!validation.valid) {
                console.warn(`[Mention] Rechazando mención por adjunto inválido: ${validation.error}`);
                await feedback.finish();
                await sendTextMessage(channel, {
                    send_text: true,
                    text_content: validation.error,
                    reply_to: message.id
                });
                return;
            }
            validImageMedia.push(validation.media);
        }

        const extraNote = await resolveVideoContext(message, feedback, summarizeVideoFn);

        const history = await buildConversationContext(message, {
            limit: getContextLimit(),
            extraNote
        });

        if (validImageMedia.length > 0 && history.length > 0) {
            const triggerEntry = history[history.length - 1];
            triggerEntry.mediaAttachments = [
                ...(triggerEntry.mediaAttachments || []),
                ...validImageMedia
            ];
        }

        if (debugMode === 'full') {
            await sendDebugAttachment(channel, '⚙️ SYSTEM PROMPT', await getSystemMessage(promptContext));
            await sendDebugAttachment(channel, '💬 CONTEXTO ENVIADO', renderHistory(history));
        }

        const { response, failure, trace, usage, grounding, provider, model } = await callAgent(history, promptContext);

        if (debugMode === 'full' && trace) {
            const toolTrace = trace
                .filter(m => m.role === 'tool' || m.toolCalls)
                .map(m => m.role === 'tool'
                    ? `[TOOL RESULT] (${m.name}): ${m.content}`
                    : `[TOOL CALLS]: ${m.toolCalls.map(c => `${c.function.name}(${c.function.arguments})`).join(', ')}`)
                .join('\n\n');
            if (toolTrace) await sendDebugAttachment(channel, '🛠️ TOOL TRACE', toolTrace);
        }

        if (!response) {
            console.warn('[Mention] El modelo no devolvió respuesta.');
            await feedback.finish();
            const errorText = formatUserFacingError(
                failure || { category: 'empty_response', finishReason: null, status: null, model: model || promptContext.model || null },
                { debugMode }
            );
            await sendTextMessage(channel, {
                send_text: true,
                text_content: errorText,
                reply_to: message.id
            });
            return;
        }

        const parsed = parseAIResponse(response);

        if (!hasDeliverableOutput(parsed)) {
            console.warn('[Mention] La respuesta del modelo no produjo contenido entregable.');
            await feedback.finish();
            const errorText = formatUserFacingError(
                failure || { category: 'empty_response', finishReason: null, status: null, model: model || promptContext.model || null },
                { debugMode }
            );
            await sendTextMessage(channel, {
                send_text: true,
                text_content: errorText,
                reply_to: message.id
            });
            return;
        }

        await feedback.finish();

        let isFirst = true;
        for (const output of parsed.messages) {
            if (isDeliverableText(output) || output.attachment) {
                // Solo el primer mensaje se envía como reply, para no repetir la cita
                await sendTextMessage(channel, { ...output, reply_to: isFirst ? message.id : null });
                isFirst = false;
            }
            if (output.reaction) {
                await sendReactions(message, output.reaction);
            }
        }

        await sendResponseDebug(debugMode, channel, message, response, { usage, grounding, provider, model });

    } catch (error) {
        console.error('[Mention] Error procesando la mención:', error);
        const info = classifyError(error);
        recordError({
            component: 'agent',
            provider: resolveProviderName(null, ''),
            model: promptContext.model || null,
            status: info.status,
            category: 'agent_error',
            summary: `Mention pipeline error (${info.category}): ${info.summary}`
        });
        await feedback.finish();
        const errorText = formatUserFacingError(
            { category: info.category, finishReason: null, status: info.status, model: promptContext.model || null },
            { debugMode }
        );
        await sendTextMessage(channel, {
            send_text: true,
            text_content: errorText,
            reply_to: message.id
        });
    } finally {
        await feedback.finish();
    }
}
