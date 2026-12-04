/**
 * Turn Feedback Controller — manages typing keep-alive and a single temporary
 * status notice per conversational turn.
 *
 * Guarantees:
 * - Keeps Discord's typing indicator alive across long turns (~8s interval).
 * - Ignores typing API failures safely (sync throws and rejected promises).
 * - Emits at most one temporary status notice per turn (either an explicit
 *   notice such as YouTube summarization, or a delayed notice on slow turns).
 * - Always stops timers and deletes any temporary notice cleanly before
 *   sending a final reply or exiting on error/exception.
 */

export const DEFAULT_TYPING_INTERVAL_MS = 8000;
export const DEFAULT_DELAYED_NOTICE_MS = 13000;
export const DEFAULT_DELAYED_NOTICE_TEXT = '⏳ **Sigo pensando...** dame unos segundos.';

/**
 * Creates a per-turn feedback controller for a Discord channel.
 * @param {Object} channel - Discord text channel (supports sendTyping / send)
 * @param {Object} [options]
 * @param {number} [options.typingIntervalMs=8000]
 * @param {number|null} [options.delayedNoticeMs=13000]
 * @param {string} [options.delayedNoticeText]
 */
export function createTurnFeedback(channel, options = {}) {
    const typingIntervalMs = options.typingIntervalMs ?? DEFAULT_TYPING_INTERVAL_MS;
    const delayedNoticeMs = options.delayedNoticeMs === undefined
        ? DEFAULT_DELAYED_NOTICE_MS
        : options.delayedNoticeMs;
    const delayedNoticeText = options.delayedNoticeText ?? DEFAULT_DELAYED_NOTICE_TEXT;

    let active = false;
    let finished = false;
    let typingTimer = null;
    let delayedNoticeTimer = null;
    let noticeMessage = null;
    let pendingNoticePromise = null;
    let pendingDeletePromise = null;
    let noticeShown = false;

    function triggerTyping() {
        if (!channel || typeof channel.sendTyping !== 'function') return;
        try {
            Promise.resolve(channel.sendTyping()).catch(() => {});
        } catch {
            // Ignore synchronous typing API errors
        }
    }

    function stopTyping() {
        if (typingTimer !== null) {
            clearInterval(typingTimer);
            typingTimer = null;
        }
    }

    function clearDelayedNoticeTimer() {
        if (delayedNoticeTimer !== null) {
            clearTimeout(delayedNoticeTimer);
            delayedNoticeTimer = null;
        }
    }

    async function deleteCurrentNotice() {
        if (pendingDeletePromise) {
            await pendingDeletePromise;
            return;
        }
        const msg = noticeMessage;
        if (!msg) return;
        noticeMessage = null;
        if (typeof msg.delete === 'function') {
            pendingDeletePromise = (async () => {
                try {
                    await Promise.resolve(msg.delete());
                } catch {
                    // Ignore delete errors (already deleted, missing permissions, etc.)
                } finally {
                    pendingDeletePromise = null;
                }
            })();
            await pendingDeletePromise;
        }
    }

    function start() {
        if (finished || active) return;
        active = true;

        triggerTyping();

        if (typeof typingIntervalMs === 'number' && typingIntervalMs > 0) {
            typingTimer = setInterval(() => {
                if (active && !finished) {
                    triggerTyping();
                }
            }, typingIntervalMs);
            typingTimer.unref?.();
        }

        if (typeof delayedNoticeMs === 'number' && delayedNoticeMs > 0) {
            delayedNoticeTimer = setTimeout(() => {
                delayedNoticeTimer = null;
                if (!active || finished || noticeShown) return;
                void showNotice(delayedNoticeText);
            }, delayedNoticeMs);
            delayedNoticeTimer.unref?.();
        }
    }

    async function showNotice(text) {
        if (finished || !text) return null;
        clearDelayedNoticeTimer();
        noticeShown = true;

        if (pendingNoticePromise) {
            await pendingNoticePromise;
            if (finished) {
                await deleteCurrentNotice();
                return null;
            }
        }

        if (noticeMessage) {
            if (typeof noticeMessage.edit === 'function') {
                try {
                    await Promise.resolve(noticeMessage.edit(text));
                } catch {
                    // Ignore edit errors on temporary notice
                }
            }
            return noticeMessage;
        }

        if (!channel || typeof channel.send !== 'function') return null;

        const sendPromise = (async () => {
            try {
                const sent = await channel.send(text);
                if (sent) {
                    noticeMessage = sent;
                }
                return sent || null;
            } catch {
                return null;
            }
        })();

        pendingNoticePromise = sendPromise;
        await sendPromise;
        if (pendingNoticePromise === sendPromise) {
            pendingNoticePromise = null;
        }

        if (finished) {
            await deleteCurrentNotice();
            return null;
        }

        return noticeMessage;
    }

    async function clearNotice() {
        clearDelayedNoticeTimer();
        if (pendingNoticePromise) {
            await pendingNoticePromise;
        }
        await deleteCurrentNotice();
    }

    async function finish() {
        finished = true;
        active = false;
        stopTyping();
        await clearNotice();
    }

    return {
        start,
        stopTyping,
        showNotice,
        clearNotice,
        finish,
    };
}
