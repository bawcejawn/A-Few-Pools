// config.json as JSON, also when an editor or PowerShell 5.1 (Set-Content -Encoding utf8) saved it with a byte-order
// mark in front: JSON.parse refuses that invisible mark, and the bot would not start (Carl, 2026-12-16).
'use strict';
const fs = require('fs');

const parseConfig = text => JSON.parse(String(text).replace(/^\uFEFF/, ''));
const readConfig = file => parseConfig(fs.readFileSync(file, 'utf8'));

module.exports = { readConfig, parseConfig };
