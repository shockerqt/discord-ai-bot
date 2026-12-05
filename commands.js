import 'dotenv/config';
import { InstallGlobalCommands } from './utils.js';
import * as configureCommand from './commands/configure.js';
import * as pingCommand from './commands/ping.js';
import * as joinCommand from './commands/join.js';
import * as leaveCommand from './commands/leave.js';
import * as debugCommand from './commands/debug.js';
import * as historyCommand from './commands/history.js';
import * as poolCommand from './commands/pool.js';
import * as puyoCommand from './commands/puyo.js';

// Aggregate all commands
const ALL_COMMANDS = [
  configureCommand.data,
  pingCommand.data,
  joinCommand.data,
  leaveCommand.data,
  debugCommand.data,
  historyCommand.data,
  poolCommand.data,
  puyoCommand.data,
];

InstallGlobalCommands(process.env.APP_ID, ALL_COMMANDS);
