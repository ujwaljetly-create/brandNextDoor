const existing = require('./index');
const orders = require('./orders');
const social = require('./social');
const socialContent = require('./social_content');
module.exports = { ...existing, ...orders, ...social, ...socialContent };

