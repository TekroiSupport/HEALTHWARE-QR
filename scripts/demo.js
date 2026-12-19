// Runs the app against the mock Service Layer, for a demo without SAP.
// Log in with any user name and the password "manager".
import http from 'node:http';
import { createApp } from '../server.js';
import { loadConfig } from '../lib/config.js';
import { startMockServiceLayer } from '../test/mock-sl.js';

const sl = await startMockServiceLayer();
const config = { ...loadConfig({ SL_BASE_URL: sl.url, SL_COMPANY_DB: 'DEMO (mock SAP)', PORT: process.env.PORT ?? '8080' }), demo: true };
const app = createApp(config);
http.createServer(app.handle).listen(config.port, () => {
  console.log(`Demo on http://localhost:${config.port}  (any user, password "manager"; mock SAP, nothing is posted)`);
});
