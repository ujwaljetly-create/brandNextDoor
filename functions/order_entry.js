const existing = require('./index');
const orders = require('./orders');
const social = require('./social');
const socialContent = require('./social_content');
const socialImage = require('./social_image');
const socialPublish = require('./social_publish');
const facebookPage = require('./facebook_page');
module.exports = { ...existing, ...orders, ...social, ...socialContent, ...socialImage, ...socialPublish, ...facebookPage };

