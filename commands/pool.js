import { InteractionResponseType } from 'discord-interactions';
import { GAME_REGISTRY } from '../activities/registry.js';

export function arcadeCommandData(registry = GAME_REGISTRY) {
  return registry.map(({ id, title }) => ({
    name: id,
    description: `Play ${title} in Lumi Arcade`,
    type: 1, // CHAT_INPUT
  }));
}

async function requestActivityInstance({ id, token }, fetchImpl) {
  try {
    // The interaction token is part of this URL. Keep it out of logs and disable redirects.
    const interaction = `${encodeURIComponent(id)}/${encodeURIComponent(token)}`;
    const response = await fetchImpl(`https://discord.com/api/v10/interactions/${interaction}/callback?with_response=true`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: InteractionResponseType.LAUNCH_ACTIVITY }),
      signal: AbortSignal.timeout(2000),
      redirect: 'error',
    });
    if (!response.ok) {
      console.warn(`[arcade] Discord rejected the activity launch (${response.status})`);
      await response.body?.cancel();
      return null;
    }
    const callback = await response.json();
    return callback?.resource?.activity_instance?.id ?? callback?.interaction?.activity_instance_id ?? null;
  } catch {
    console.warn('[arcade] Discord activity launch could not be confirmed');
    return null;
  }
}

export function createArcadeCommands(trackLaunch, { registry, fetchImpl = fetch } = {}) {
  return Object.fromEntries(arcadeCommandData(registry).map((data) => [data.name, {
    data,
    async execute(req, res) {
      await trackLaunch(data.name, () => requestActivityInstance(req.body, fetchImpl));
      // The callback request is the interaction response. Acknowledge the incoming webhook separately.
      return res.status(202).end();
    },
  }]));
}
