// Serve the real page and toast components with controlled HTTP responses for
// interactive browser verification; no application or provider data is touched.
const path = require('node:path'), fs = require('node:fs'), os = require('node:os'), http = require('node:http');
const root = path.resolve(__dirname, '../..');
(async () => {
  const output = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-phone-delete-ui-'));
  const mocks = {
    '@/components/auth-provider': 'const auth={wildcard:true,can:()=>true};export const useAuth=()=>auth;export const Can=({children})=>children;',
    '@/components/help/HelpProvider': 'const help={openHelp(){},registerHelpPortalContainer(){}};export const useHelp=()=>help;',
    '@/lib/experimental-features-client': 'export const useExperimentalFeatures=()=>({enabled:true,loading:false});export const notifyExperimentalFeaturesChanged=()=>{};',
    'next/navigation': 'const router={replace(){}};export const useRouter=()=>router;export const usePathname=()=>"/admin/phones-provisioning";export const useSearchParams=()=>new URLSearchParams();',
    '@/components/admin/SystemSectionNav': 'export const SystemSectionPage=({children})=>children;',
    '@/components/contact-center/WorkspacePageLayout': 'export const AdminPageHeader=({actions})=>actions;export const AdminPageShell=({children})=>children;',
  };
  await require('esbuild').build({ entryPoints:[path.join(__dirname,'phone-deletion.fixture.jsx')], bundle:true, outfile:path.join(output,'app.js'),platform:'browser',jsx:'automatic',inject:[path.join(__dirname,'process-shim.js')],alias:{'@':root},define:{'process.env.NODE_ENV':'"development"'},plugins:[{name:'fixture',setup(build){build.onResolve({filter:/.*/},args=>mocks[args.path]?{path:args.path,namespace:'mock'}:undefined);build.onLoad({filter:/.*/,namespace:'mock'},args=>({contents:mocks[args.path],loader:'jsx'}));}}]});
  const css=await require('postcss')([require('@tailwindcss/postcss')({base:root})]).process(fs.readFileSync(path.join(root,'app/globals.css'),'utf8'),{from:path.join(root,'app/globals.css')});fs.writeFileSync(path.join(output,'app.css'),css.css);
  const server=http.createServer((request,response)=>{const asset=request.url==='/app.js'?'app.js':request.url==='/app.css'?'app.css':null;response.setHeader('Content-Type',asset==='app.js'?'text/javascript':asset==='app.css'?'text/css':'text/html');response.end(asset?fs.readFileSync(path.join(output,asset)):'<!doctype html><html><head><link rel="stylesheet" href="/app.css"></head><body class="bg-background text-foreground"><div id="root"></div><script src="/app.js"></script></body></html>');});
  server.listen(0,'127.0.0.1',()=>console.log(JSON.stringify({url:`http://127.0.0.1:${server.address().port}`,output})));
})().catch(error=>{console.error(error);process.exitCode=1;});
