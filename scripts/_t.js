const e = require('electron');
console.log('type', typeof e, Object.keys(e || {}).slice(0,8));
console.log('has app', !!e.app);
