import { getPostgresPool } from '../lib/postgres.mjs';
import { performJob } from '../lib/ai-reporting/jobs.mjs';
const pool=getPostgresPool();
process.once('SIGTERM',async()=>{const {closeReportingBrowsers}=await import('../lib/ai-reporting/exports.mjs');await closeReportingBrowsers();process.exit(0);});
try{await performJob(pool,process.argv[2],process.argv[3]);}finally{await pool?.end();process.disconnect?.();}
