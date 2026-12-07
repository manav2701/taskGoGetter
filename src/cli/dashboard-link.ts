import 'dotenv/config';
import { getConfig } from '../config/env.js';
import { createSignedDashboardUrl, signDashboardToken } from '../web/auth.js';

const config = getConfig();
const url = createSignedDashboardUrl(config);
const token = signDashboardToken(config.DASHBOARD_SECRET);

console.info('Signed 24h token:', token);
if (url) {
  console.info('Dashboard URL:', url);
} else {
  console.info(`Local URL: http://localhost:${config.PORT}/d/${token}`);
}
