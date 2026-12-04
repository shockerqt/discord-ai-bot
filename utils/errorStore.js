/**
 * Bounded, sanitized in-memory ring buffer for recent runtime errors.
 *
 * Security & privacy invariants:
 * - Never persists user prompts, Discord message contents, tool user arguments,
 *   YouTube URLs, or literal attachment filenames.
 * - Redacts API keys, Bearer/Basic tokens, auth headers, and sensitive query params.
 * - Caps stored entries (FIFO eviction) and summary length (single line, <= 240 chars).
 */

export const MAX_ENTRIES = 30;
export const MAX_SUMMARY_LENGTH = 240;
export const VALID_COMPONENTS = new Set(['gemini', 'agent', 'tool', 'media']);

const entries = [];
let nextId = 1;

/**
 * Redacts credentials/secrets, collapses whitespace/newlines, and truncates to MAX_SUMMARY_LENGTH.
 * @param {unknown} value
 * @returns {string}
 */
export function sanitizeText(value) {
    if (value === null || value === undefined) return '';
    let text = String(value);

    // Known API key / token formats
    text = text.replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED]');
    text = text.replace(/\bgsk_[0-9A-Za-z_-]{16,}/g, '[REDACTED]');
    text = text.replace(/\bsk-(?:proj-|ant-)?[0-9A-Za-z_-]{16,}/g, '[REDACTED]');
    text = text.replace(/\b[MN][A-Za-z\d]{23,}\.[\w-]{6}\.[\w-]{27,}\b/g, '[REDACTED]');

    // Authorization headers and Bearer/Basic tokens
    text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [REDACTED]');
    text = text.replace(
        /\b(authorization|x-goog-api-key|x-api-key|api[_-]?key)\s*[:=]\s*["']?[^\s"',;&}]+["']?/gi,
        '$1=[REDACTED]'
    );

    // Sensitive query string parameters (including Discord CDN signed params)
    text = text.replace(
        /([?&](?:key|api_key|apikey|token|access_token|auth|secret|password|sig|signature|hm|ex|is)=)([^&\s"'<>]+)/gi,
        '$1[REDACTED]'
    );

    // Collapse newlines/control whitespace to a single line
    text = text.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();

    if (text.length > MAX_SUMMARY_LENGTH) {
        text = text.slice(0, MAX_SUMMARY_LENGTH - 3) + '...';
    }

    return text;
}

/**
 * Extracts a clean message and optional embedded HTTP status from SDK errors
 * (including @google/genai errors that embed JSON inside error.message).
 * @param {unknown} error
 * @returns {{ message: string, embeddedStatus: number | null }}
 */
function extractErrorDetails(error) {
    if (typeof error === 'string') {
        return { message: error, embeddedStatus: null };
    }

    const rawMessage = typeof error?.message === 'string' ? error.message : '';
    let message = rawMessage;
    let embeddedStatus = null;

    const trimmed = rawMessage.trim();
    if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        try {
            const parsed = JSON.parse(trimmed);
            const inner = parsed?.error || parsed;
            if (typeof inner?.message === 'string' && inner.message.trim()) {
                message = inner.message.trim();
            }
            const code = Number(inner?.code);
            if (Number.isInteger(code) && code >= 100 && code <= 599) {
                embeddedStatus = code;
            }
        } catch {
            // Fall back to rawMessage
        }
    }

    if (embeddedStatus === null && rawMessage) {
        const codeMatch = rawMessage.match(/"code"\s*:\s*(\d{3})/) || rawMessage.match(/\bHTTP\s+(\d{3})\b/i);
        if (codeMatch) {
            const parsedCode = Number(codeMatch[1]);
            if (Number.isInteger(parsedCode) && parsedCode >= 100 && parsedCode <= 599) {
                embeddedStatus = parsedCode;
            }
        }
    }

    return { message, embeddedStatus };
}

/**
 * Classifies a runtime Error into normalized { status, category, summary }.
 * @param {unknown} error
 * @returns {{ status: number | null, category: string, summary: string }}
 */
export function classifyError(error) {
    const { message, embeddedStatus } = extractErrorDetails(error);
    const rawStatus = error?.status ?? error?.httpStatus ?? error?.response?.status ?? embeddedStatus;
    const status = Number.isInteger(Number(rawStatus)) && Number(rawStatus) >= 100 && Number(rawStatus) <= 599
        ? Number(rawStatus)
        : null;

    const lower = (message || '').toLowerCase();
    let category = 'unknown_error';

    if (status === 429 || lower.includes('resource_exhausted') || lower.includes('quota') || lower.includes('rate limit')) {
        category = 'rate_limit';
    } else if (
        error?.name === 'AbortError'
        || error?.code === 'ETIMEDOUT'
        || status === 504
        || lower.includes('deadline_exceeded')
        || lower.includes('timeout')
        || lower.includes('timed out')
        || lower.includes('abort')
    ) {
        category = 'timeout';
    } else if (status === 503 || lower.includes('high demand') || lower.includes('overloaded') || lower.includes('unavailable')) {
        category = 'overloaded';
    } else if (
        status === 401
        || status === 403
        || lower.includes('unauthenticated')
        || lower.includes('permission_denied')
        || lower.includes('invalid api key')
        || lower.includes('unauthorized')
        || lower.includes('forbidden')
    ) {
        category = 'auth_error';
    } else if (status === 400 || lower.includes('invalid_argument') || lower.includes('bad request')) {
        category = 'invalid_request';
    } else if (status !== null && status >= 500 && status < 600) {
        category = 'upstream_error';
    } else if (
        error?.code === 'ECONNRESET'
        || error?.code === 'ENOTFOUND'
        || error?.code === 'ECONNREFUSED'
        || lower.includes('fetch failed')
        || lower.includes('network')
    ) {
        category = 'network_error';
    }

    const summary = sanitizeText(message || error?.name || 'Unknown error') || 'Unknown error';
    return { status, category, summary };
}

/**
 * Records a sanitized error entry in the bounded ring buffer.
 * @param {Object} entry
 * @returns {{ id: number, timestamp: string, component: string, provider: string | null, model: string | null, status: number | null, category: string, summary: string }}
 */
export function recordError(entry = {}) {
    const classified = entry.error ? classifyError(entry.error) : null;

    const rawComponent = typeof entry.component === 'string' ? entry.component.trim().toLowerCase() : '';
    const component = VALID_COMPONENTS.has(rawComponent) ? rawComponent : 'agent';

    const rawStatus = entry.status !== undefined ? entry.status : classified?.status ?? null;
    const status = rawStatus !== null && Number.isInteger(Number(rawStatus)) && Number(rawStatus) >= 100 && Number(rawStatus) <= 599
        ? Number(rawStatus)
        : null;

    const category = sanitizeText(entry.category || classified?.category || 'unknown_error') || 'unknown_error';
    const summary = sanitizeText(entry.summary || classified?.summary || 'Unknown error') || 'Unknown error';
    const provider = entry.provider ? (sanitizeText(entry.provider) || null) : null;
    const model = entry.model ? (sanitizeText(entry.model) || null) : null;

    const record = {
        id: nextId++,
        timestamp: new Date().toISOString(),
        component,
        provider,
        model,
        status,
        category,
        summary,
    };

    entries.push(record);
    if (entries.length > MAX_ENTRIES) {
        entries.shift();
    }

    return { ...record };
}

/**
 * Returns recent error entries in reverse-chronological order (newest first).
 * @param {{ limit?: number, component?: string | null }} [options]
 * @returns {Array<Object>}
 */
export function getRecentErrors({ limit = 5, component = null } = {}) {
    const parsedLimit = Number(limit);
    const boundedLimit = Number.isFinite(parsedLimit)
        ? Math.min(Math.max(Math.trunc(parsedLimit), 1), 15)
        : 5;

    const normalizedComponent = typeof component === 'string' && component.trim()
        ? component.trim().toLowerCase()
        : null;

    if (normalizedComponent && !VALID_COMPONENTS.has(normalizedComponent)) {
        return [];
    }

    const filtered = normalizedComponent
        ? entries.filter(item => item.component === normalizedComponent)
        : entries;

    return filtered
        .slice()
        .reverse()
        .slice(0, boundedLimit)
        .map(item => ({ ...item }));
}

/**
 * Returns the total number of entries currently stored in the ring buffer.
 * @returns {number}
 */
export function getStoredErrorCount() {
    return entries.length;
}

/**
 * Clears all stored errors and resets the monotonic ID counter (for test isolation).
 */
export function clearRecentErrors() {
    entries.length = 0;
    nextId = 1;
}
