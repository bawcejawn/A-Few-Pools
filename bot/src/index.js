// Entry point: node src/index.js [--config path]
const fs = require('fs');
const { readConfig } = require('./config-file');
const path = require('path');
const { Bot } = require('./bot');
const { Notifier } = require('./notify');

const argIdx = process.argv.indexOf('--config');
const cfgPath = argIdx > 0 ? process.argv[argIdx + 1] : path.join(__dirname, '..', 'config.json');
if (!fs.existsSync(cfgPath)) {
  console.error(`No config at ${cfgPath}. Copy config.example.json to config.json and edit it.`);
  process.exit(1);
}
const cfg = readConfig(cfgPath);
if (cfg.mode === 'live' && !/^1[1-9A-HJ-NP-Za-km-z]{25,34}$/.test(cfg.producerAddress || '')) {
  console.error('producerAddress in config.json does not look like a Koinos address. Refusing to run live.');
  process.exit(1);
}
// AB-067: a live bot with no way to email an upgrade alert would trade on blind
if (cfg.mode === 'live' && !new Notifier(cfg, () => {}, path.join(__dirname, '..', 'data')).canEmail) {
  console.error('No email route in config.json ("alerts": url + secret, made by workers/alerts/setup-alerts.mjs): the bot could not email you an upgrade alert. Refusing to run live. Set it up, or run in paper mode.');
  process.exit(1);
}
const { acquireLock } = require('./guard');
const dataDir = path.join(__dirname, '..', 'data');
fs.mkdirSync(dataDir, { recursive: true });
try { acquireLock(dataDir); } catch (e) { console.error(e.message); process.exit(e.code === 'BOT_RUNNING' ? 3 : 1); } // 3: start-bot.bat closes; 1: it tries again in 10 s
const bot = new Bot(cfg);
process.on('SIGINT', () => { console.log('summary', bot.summary()); process.exit(0); });
bot.run();
