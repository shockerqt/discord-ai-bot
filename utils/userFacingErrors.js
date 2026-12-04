/**
 * User-Facing Error Formatter — maps structured AI/pipeline failure metadata
 * to clear Spanish user-facing messages without leaking raw error messages
 * or credentials.
 */
import { sanitizeText } from './errorStore.js';

export const BLOCKED_FINISH_REASONS = new Set([
    'SAFETY',
    'RECITATION',
    'PROHIBITED_CONTENT',
    'BLOCKLIST',
    'SPII',
]);

const CATEGORY_MESSAGES = {
    rate_limit: '⚠️ Ahora mismo alcancé el límite de uso del servicio de IA. Probá de nuevo en unos minutos.',
    overloaded: '⚠️ El servicio de IA está con mucha demanda en este momento. Probá de nuevo en unos segundos.',
    timeout: '⏱️ La respuesta tardó demasiado en generarse y se agotó el tiempo de espera. Probá de nuevo en un momento.',
    auth_error: '⚠️ Hay un problema de autenticación con el servicio de IA. Avisale a un administrador.',
    invalid_request: '⚠️ No pude procesar esa solicitud con el servicio de IA. Probá reformular el mensaje.',
    upstream_error: '⚠️ El servicio de IA devolvió un error temporal. Probá de nuevo en unos segundos.',
    network_error: '⚠️ Tuve un problema de conexión con el servicio de IA. Probá de nuevo en unos segundos.',
    content_blocked: '⚠️ No pude responder a ese mensaje porque el filtro de seguridad del modelo bloqueó la salida.',
    max_tokens: '⚠️ La respuesta se cortó por el límite máximo de longitud antes de completarse. Probá pedir algo más breve.',
    empty_response: '⚠️ El modelo devolvió una respuesta vacía y no pude contestarte. Probá de nuevo en unos segundos.',
    unknown_error: '⚠️ Ocurrió un error inesperado al generar la respuesta. Probá de nuevo en unos segundos.',
};

/**
 * Formats a structured failure object into a safe user-facing message.
 * Never includes raw err.message in normal or debug mode.
 *
 * @param {{ category?: string, finishReason?: string | null, status?: number | null, model?: string | null } | null} failure
 * @param {{ debugMode?: string | null }} [options]
 * @returns {string}
 */
export function formatUserFacingError(failure, { debugMode = null } = {}) {
    const rawFinishReason = typeof failure?.finishReason === 'string'
        ? failure.finishReason.trim().toUpperCase()
        : null;
    const finishReason = rawFinishReason || null;

    let effectiveCategory = typeof failure?.category === 'string' && failure.category.trim()
        ? failure.category.trim().toLowerCase()
        : 'unknown_error';

    if (finishReason && BLOCKED_FINISH_REASONS.has(finishReason)) {
        effectiveCategory = 'content_blocked';
    } else if (finishReason === 'MAX_TOKENS') {
        effectiveCategory = 'max_tokens';
    }

    const baseMessage = CATEGORY_MESSAGES[effectiveCategory] || CATEGORY_MESSAGES.unknown_error;

    if (!debugMode || debugMode === 'off') {
        return baseMessage;
    }

    const details = [`category=${sanitizeText(effectiveCategory) || 'unknown_error'}`];

    if (finishReason) {
        const safeReason = sanitizeText(finishReason);
        if (safeReason) details.push(`finishReason=${safeReason}`);
    }

    if (failure?.model) {
        const safeModel = sanitizeText(failure.model);
        if (safeModel) details.push(`model=${safeModel}`);
    }

    const statusNum = failure?.status !== null && failure?.status !== undefined
        ? Number(failure.status)
        : NaN;
    if (Number.isInteger(statusNum) && statusNum >= 100 && statusNum <= 599) {
        details.push(`status=${statusNum}`);
    }

    return `${baseMessage}\n\`[debug: ${details.join(' | ')}]\``;
}
