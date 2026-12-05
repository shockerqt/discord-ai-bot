import { InteractionResponseType } from 'discord-interactions';

export const data = {
  name: 'puyo',
  description: 'Launch Lumi Arcade Puyo Puyo in this voice channel',
  type: 1, // CHAT_INPUT
};

export async function execute(_req, res) {
  return res.send({
    type: InteractionResponseType.LAUNCH_ACTIVITY,
  });
}
