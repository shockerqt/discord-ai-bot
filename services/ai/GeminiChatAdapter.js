import { GoogleGenAI } from '@google/genai';
import { ChatCompletionProvider } from './ChatCompletionProvider.js';
import { recordError, classifyError } from '../../utils/errorStore.js';

export class GeminiChatAdapter extends ChatCompletionProvider {
    constructor(config) {
        super(config);
        this.client = new GoogleGenAI({ apiKey: config.apiKey });
    }

    /**
     * Transforms internal messages [{role, content}] to Gemini's format.
     * Gemini uses 'user' and 'model' roles (not 'assistant').
     * System messages are extracted and passed via systemInstruction config.
     * Tool messages need special handling.
     * Now async to support downloading audio attachments.
     */
    async _transformMessages(messages, model = null) {
        const systemMessages = [];
        const contents = [];

        for (const msg of messages) {
            if (msg.role === 'system') {
                systemMessages.push(msg.content);
                continue;
            }

            if (msg.role === 'assistant') {
                const parts = [];
                if (msg.content) {
                    parts.push({ text: msg.content });
                }
                // Handle tool calls from assistant
                if (msg.toolCalls && msg.toolCalls.length > 0) {
                    for (const tc of msg.toolCalls) {
                        let args = {};
                        try {
                            args = typeof tc.function.arguments === 'string'
                                ? JSON.parse(tc.function.arguments)
                                : tc.function.arguments;
                        } catch (e) {
                            args = {};
                        }
                        const partData = {
                            functionCall: {
                                name: tc.function.name,
                                args: args
                            }
                        };
                        if (tc.thoughtSignature) {
                            partData.thoughtSignature = tc.thoughtSignature;
                        }
                        parts.push(partData);
                    }
                }
                contents.push({ role: 'model', parts });
                continue;
            }

            if (msg.role === 'tool') {
                // Tool result — Gemini expects functionResponse parts
                let responseData;
                try {
                    responseData = typeof msg.content === 'string'
                        ? JSON.parse(msg.content)
                        : msg.content;
                } catch (e) {
                    responseData = { result: msg.content };
                }
                const funcRes = {
                    name: msg.name,
                    response: responseData
                };
                const toolCallId = msg.toolCallId || msg.tool_call_id;
                if (toolCallId) {
                    funcRes.id = toolCallId;
                }
                contents.push({
                    role: 'user',
                    parts: [{
                        functionResponse: funcRes
                    }]
                });
                continue;
            }

            // Regular user message — may include multimedia
            const parts = [];

            // Text content first
            if (msg.content) {
                parts.push({ text: msg.content });
            }

            // Inject media parts if present
            if (msg.mediaAttachments?.length > 0) {
                for (const media of msg.mediaAttachments) {
                    if (media.type === 'youtube') {
                        // YouTube: Now handled via background processing + text summary injection.
                        // We skip multimodal injection here to avoid redundancy and heavy processing in the main loop.
                        console.log(`[GeminiAdapter] Skipping multimodal YouTube injection for: ${media.url} (using text summary)`);
                    } else if (media.type === 'audio') {
                        try {
                            const audioPart = await this._resolveAudioPart(media);
                            if (audioPart) {
                                parts.push(audioPart);
                                console.log(`[GeminiAdapter] Injecting audio part: ${media.filename} (${media.mimeType})`);
                            }
                        } catch (err) {
                            console.error(`[GeminiAdapter] Failed to resolve audio ${media.filename}:`, err.message);
                            const info = classifyError(err);
                            recordError({
                                component: 'media',
                                provider: 'Gemini',
                                model,
                                status: info.status,
                                category: info.category === 'unknown_error' ? 'media_error' : info.category,
                                summary: `Audio attachment resolution failed: ${info.summary}`
                            });
                            // Graceful degradation: add a text note so Lumi knows
                            parts.push({ text: `[Audio adjunto: ${media.filename} — no se pudo procesar]` });
                        }
                    } else if (media.type === 'image') {
                        try {
                            const imagePart = await this._resolveImagePart(media);
                            if (imagePart) {
                                parts.push(imagePart);
                                console.log(`[GeminiAdapter] Injecting image part: ${media.filename} (${media.mimeType})`);
                            }
                        } catch (err) {
                            console.error(`[GeminiAdapter] Failed to resolve image ${media.filename}:`, err.message);
                            const info = classifyError(err);
                            recordError({
                                component: 'media',
                                provider: 'Gemini',
                                model,
                                status: info.status,
                                category: info.category === 'unknown_error' ? 'media_error' : info.category,
                                summary: `Image attachment resolution failed: ${info.summary}`
                            });
                            // Graceful degradation: add a text note so Lumi knows
                            parts.push({ text: `[Imagen adjunta: ${media.filename} — no se pudo procesar]` });
                        }
                    }
                }
            }

            contents.push({
                role: 'user',
                parts: parts.length > 0 ? parts : [{ text: '' }]
            });
        }

        return { systemInstruction: systemMessages.join('\n\n'), contents };
    }

    /**
     * Resolves an audio media attachment to a Gemini API part.
     * Uses inlineData for files <=10MB, File API upload for larger ones.
     * @param {{ url: string, mimeType: string, filename: string, size: number }} media
     * @returns {Promise<Object>} Gemini part object
     */
    async _resolveAudioPart(media) {
        const INLINE_THRESHOLD = 10 * 1024 * 1024; // 10 MB

        // Fetch audio data from Discord CDN
        const response = await fetch(media.url);
        if (!response.ok) throw new Error(`HTTP ${response.status} fetching audio`);
        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);

        if (media.size <= INLINE_THRESHOLD) {
            // Inline: base64 encode
            return {
                inlineData: {
                    mimeType: media.mimeType,
                    data: buffer.toString('base64'),
                }
            };
        } else {
            // File API upload for larger files
            const { createReadStream } = await import('node:stream');
            const { Readable } = await import('node:stream');
            console.log(`[GeminiAdapter] Uploading audio ${media.filename} via File API...`);
            const blob = new Blob([buffer], { type: media.mimeType });
            const uploadedFile = await this.client.files.upload({
                file: blob,
                config: { mimeType: media.mimeType, displayName: media.filename },
            });
            return {
                fileData: {
                    fileUri: uploadedFile.uri,
                    mimeType: uploadedFile.mimeType,
                }
            };
        }
    }

    /**
     * Resolves an image media attachment to an inlineData Gemini API part.
     * Passes inlineData multimodal image parts directly to Gemini Flash.
     * @param {{ url?: string, mimeType: string, filename?: string, size?: number, data?: string, buffer?: Buffer }} media
     * @returns {Promise<Object>} Gemini part object with inlineData
     */
    async _resolveImagePart(media) {
        // Base64 already supplied
        if (media.data) {
            return {
                inlineData: {
                    mimeType: media.mimeType,
                    data: media.data,
                }
            };
        }

        // Buffer supplied
        if (media.buffer) {
            const buffer = Buffer.isBuffer(media.buffer) ? media.buffer : Buffer.from(media.buffer);
            return {
                inlineData: {
                    mimeType: media.mimeType,
                    data: buffer.toString('base64'),
                }
            };
        }

        // Data URI
        if (media.url && media.url.startsWith('data:')) {
            const commaIdx = media.url.indexOf(',');
            const base64Data = commaIdx >= 0 ? media.url.slice(commaIdx + 1) : media.url;
            return {
                inlineData: {
                    mimeType: media.mimeType,
                    data: base64Data,
                }
            };
        }

        // Fetch image data from URL
        if (media.url) {
            const response = await fetch(media.url);
            if (!response.ok) throw new Error(`HTTP ${response.status} fetching image`);
            const arrayBuffer = await response.arrayBuffer();
            const buffer = Buffer.from(arrayBuffer);

            return {
                inlineData: {
                    mimeType: media.mimeType,
                    data: buffer.toString('base64'),
                }
            };
        }

        throw new Error('No image data or URL provided');
    }

    /**
     * Transforms internal tool definitions (OpenAI/Mistral format) to Gemini format.
     * Input format: [{ type: 'function', function: { name, description, parameters } }]
     * Output format: [{ functionDeclarations: [{ name, description, parameters }] }]
     */
    _transformTools(tools) {
        if (!tools || tools.length === 0) return undefined;

        const uppercaseType = (schema) => {
            if (!schema) return schema;
            const newSchema = { ...schema };
            if (typeof newSchema.type === 'string') {
                newSchema.type = newSchema.type.toUpperCase();
            }
            if (newSchema.properties) {
                newSchema.properties = { ...newSchema.properties };
                for (const key in newSchema.properties) {
                    newSchema.properties[key] = uppercaseType(newSchema.properties[key]);
                }
            }
            if (newSchema.items) {
                newSchema.items = uppercaseType(newSchema.items);
            }
            return newSchema;
        };

        const declarations = tools.map(tool => {
            const func = tool.function || tool;
            return {
                name: func.name,
                description: func.description,
                parameters: uppercaseType(func.parameters)
            };
        });

        return [{ functionDeclarations: declarations }];
    }

    /**
     * Normalizes Gemini groundingMetadata into deduplicated queries and web sources.
     * @param {Object} response
     * @returns {{ queries: string[], sources: Array<{ title: string, uri: string }> }}
     */
    _extractGroundingMetadata(response) {
        const meta = response?.candidates?.[0]?.groundingMetadata;
        if (!meta) return { queries: [], sources: [] };

        const queries = [...new Set(
            (meta.webSearchQueries || [])
                .map(q => String(q || '').trim())
                .filter(Boolean)
        )];

        const sources = [];
        const seenUris = new Set();
        for (const chunk of meta.groundingChunks || []) {
            const web = chunk?.web;
            if (!web) continue;
            const uri = String(web.uri || '').trim();
            const title = String(web.title || '').trim();
            if (!uri && !title) continue;
            const key = uri || title;
            if (seenUris.has(key)) continue;
            seenUris.add(key);
            sources.push({ title, uri });
        }

        return { queries, sources };
    }

    /**
     * Detects HTTP 400 / INVALID_ARGUMENT errors caused by a model rejecting
     * combined googleSearch + functionDeclarations or unsupported googleSearch.
     * @param {Error} error
     * @returns {boolean}
     */
    _isCombinedToolsUnsupportedError(error) {
        const status = error?.status || error?.httpStatus;
        const msgLower = (error?.message || '').toLowerCase();
        const isBadRequest = status === 400
            || msgLower.includes('"code":400')
            || msgLower.includes('invalid_argument');
        if (!isBadRequest) return false;
        return msgLower.includes('google_search')
            || msgLower.includes('googlesearch')
            || msgLower.includes('search')
            || msgLower.includes('grounding')
            || msgLower.includes('function_declaration')
            || msgLower.includes('multi-tool')
            || msgLower.includes('tool');
    }

    /**
     * @param {Array<Object>} messages
     * @param {Object} options
     */
    async complete(messages, options = {}) {
        const {
            model = 'gemini-4-hydrogen',
            temperature,
            maxTokens,
            tools,
            toolChoice,
            webSearch = false,
            presencePenalty,
            frequencyPenalty
        } = options;

        const { systemInstruction, contents } = await this._transformMessages(messages, model);
        const geminiTools = this._transformTools(tools);

        const config = {};
        // Gemini 4 and Gemini 3.7/3.8 use model-managed sampling. Omit legacy
        // temperature for these families while preserving it for older fallbacks.
        const isGemini4 = /^gemini-4(?:-|$)/.test(model);
        const usesModelManagedSampling = /^gemini-(?:4|3\.[78])(?:-|$)/.test(model);
        if (temperature !== undefined && !usesModelManagedSampling) {
            config.temperature = temperature;
        }
        if (usesModelManagedSampling) {
            config.thinkingConfig = { thinkingLevel: 'low' };
            config.httpOptions = { timeout: isGemini4 ? 25000 : 15000 };
        }
        if (maxTokens !== undefined) config.maxOutputTokens = maxTokens;
        // presencePenalty and frequencyPenalty are NOT supported by Gemini/Gemma models
        if (systemInstruction) config.systemInstruction = systemInstruction;

        let groundingEnabled = Boolean(webSearch);
        let groundingFallback = false;
        const requestTools = [];
        if (geminiTools) {
            requestTools.push(...geminiTools);
        }
        if (groundingEnabled) {
            requestTools.push({ googleSearch: {} });
        }
        if (requestTools.length > 0) {
            config.tools = requestTools;
        }
        if (geminiTools) {
            if (toolChoice === 'auto') {
                config.toolConfig = { functionCallingConfig: { mode: 'auto' } };
            } else if (toolChoice === 'any' || toolChoice === 'required') {
                config.toolConfig = { functionCallingConfig: { mode: 'any' } };
            }
        }


        const MAX_RETRIES = usesModelManagedSampling ? 2 : 3;
        let lastError;

        for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
            try {
                console.log(`[GeminiAdapter] Sending request to model: ${model}${attempt > 1 ? ` (attempt ${attempt})` : ''}`);
                const response = await this.client.models.generateContent({
                    model,
                    contents,
                    config
                });
                console.log(`[GeminiAdapter] Response received.`);

                // Extract content from response
                const text = response.text || '';

                // Extract function calls if any
                const toolCalls = [];
                if (response.candidates?.[0]?.content?.parts) {
                    for (const part of response.candidates[0].content.parts) {
                        if (part.functionCall) {
                            toolCalls.push({
                                id: `call_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
                                function: {
                                    name: part.functionCall.name,
                                    arguments: JSON.stringify(part.functionCall.args || {})
                                },
                                thoughtSignature: part.thoughtSignature || part.thought_signature
                            });
                        }
                    }
                }

                // Extract usage info
                const usageMetadata = response.usageMetadata || {};
                const usage = {
                    promptTokens: usageMetadata.promptTokenCount || 0,
                    completionTokens: usageMetadata.candidatesTokenCount || 0,
                    totalTokens: usageMetadata.totalTokenCount || 0,
                    cachedTokens: usageMetadata.cachedContentTokenCount || 0
                };
                const grounding = {
                    ...this._extractGroundingMetadata(response),
                    fallback: groundingFallback
                };
                const finishReason = response.candidates?.[0]?.finishReason
                    || response.promptFeedback?.blockReason
                    || null;

                return {
                    content: text,
                    toolCalls,
                    usage,
                    grounding,
                    finishReason,
                    provider: 'Gemini',
                    model,
                    rawResponse: response
                };
            } catch (error) {
                lastError = error;
                if (groundingEnabled && !groundingFallback && this._isCombinedToolsUnsupportedError(error)) {
                    console.warn(`[GeminiAdapter] Model ${model} rejected googleSearch tool combination; retrying without googleSearch.`);
                    const info = classifyError(error);
                    recordError({
                        component: 'gemini',
                        provider: 'Gemini',
                        model,
                        status: info.status ?? 400,
                        category: 'grounding_fallback',
                        summary: `Model ${model} rejected combined googleSearch + tools; retried without googleSearch (${info.summary})`
                    });
                    groundingEnabled = false;
                    groundingFallback = true;
                    if (geminiTools) {
                        config.tools = [...geminiTools];
                    } else {
                        delete config.tools;
                    }
                    attempt--;
                    continue;
                }
                const status = error?.status || error?.httpStatus;
                const msgLower = (error?.message || '').toLowerCase();
                // Retry on 500, 503, 504, or client/API timeout/abort with backoff
                const isTimeout = error?.name === 'AbortError'
                    || error?.code === 'ETIMEDOUT'
                    || status === 504
                    || msgLower.includes('timeout')
                    || msgLower.includes('deadline_exceeded')
                    || msgLower.includes('abort')
                    || msgLower.includes('"code":504');
                if ((status === 500 || status === 503 || isTimeout || error?.message?.includes('"code":500') || error?.message?.includes('"code":503')) && attempt < MAX_RETRIES) {
                    const delay = attempt * 2000; // Increased delay for 503/504s
                    console.warn(`[GeminiAdapter] ${status || 503} error on attempt ${attempt}, retrying in ${delay}ms...`);
                    await new Promise(r => setTimeout(r, delay));
                    continue;
                }
                console.error('[GeminiAdapter] Error:', error);
                if (isTimeout && !error.httpStatus) error.httpStatus = status === 504 ? 504 : 503;
                throw error;
            }
        }

        throw lastError;
    }
}
