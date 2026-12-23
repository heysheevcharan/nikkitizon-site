// Bundled into public/selfstudio/botid.js by `npm run build:botid` (rerun after updating botid).
// Must load before app.js, and must list every route that calls checkBotId() on the server.
import { initBotId } from 'botid/client/core';

initBotId({ protect: [{ path: '/api/send-strip', method: 'POST' }] });
