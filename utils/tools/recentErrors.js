/**
 * Recent Errors Tool
 * Read-only self-diagnostics tool exposing sanitized recent runtime errors.
 */
import { getRecentErrors, getStoredErrorCount, VALID_COMPONENTS } from '../errorStore.js';

const DEFAULT_LIMIT = 5;
const MIN_LIMIT = 1;
const MAX_LIMIT = 15;

export const definition = {
    type: 'function',
    function: {
        name: 'recent_errors_tool',
        description: 'Inspect sanitized recent runtime errors from this bot process (model fallbacks, Gemini grounding fallbacks, tool failures, and media errors). Read-only and safe; use when a user asks why a recent request, model fallback, tool call, or attachment failed.',
        parameters: {
            type: 'object',
            properties: {
                limit: {
                    type: 'integer',
                    description: 'Maximum number of recent errors to return (1 to 15, default 5).'
                },
                component: {
                    type: 'string',
                    enum: ['gemini', 'agent', 'tool', 'media'],
                    description: 'Optional component filter: gemini, agent, tool, or media.'
                }
            }
        }
    }
};

/**
 * Execute the recent_errors_tool.
 * @param {Object} [args]
 * @returns {Promise<string>}
 */
export async function execute(args = {}) {
    const parsedLimit = Number(args?.limit);
    const limit = Number.isFinite(parsedLimit)
        ? Math.min(Math.max(Math.trunc(parsedLimit), MIN_LIMIT), MAX_LIMIT)
        : DEFAULT_LIMIT;

    const rawComponent = typeof args?.component === 'string' ? args.component.trim().toLowerCase() : '';
    const totalStored = getStoredErrorCount();

    if (rawComponent && !VALID_COMPONENTS.has(rawComponent)) {
        return JSON.stringify({
            count: 0,
            totalStored,
            component: rawComponent,
            errors: [],
            note: `Invalid component filter '${rawComponent}'. Valid components: ${[...VALID_COMPONENTS].join(', ')}.`
        });
    }

    const errors = getRecentErrors({ limit, component: rawComponent || null });
    const payload = {
        count: errors.length,
        totalStored,
        component: rawComponent || 'all',
        errors
    };

    if (errors.length === 0) {
        payload.note = rawComponent
            ? `No recent errors recorded for component '${rawComponent}' since last bot restart.`
            : 'No recent errors recorded since last bot restart.';
    }

    return JSON.stringify(payload);
}
