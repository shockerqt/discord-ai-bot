// Standalone /activities/pool/ entry point.
import { initDiscordBridge } from '../../shared/client/discordBridge.js';
import { mount } from './game.js';

async function boot() {
  const ctx = await initDiscordBridge();
  const root = document.getElementById('pool-root') || document.body;
  mount(root, ctx);
}

boot();
