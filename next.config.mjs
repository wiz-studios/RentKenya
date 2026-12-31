// Do not allow privileged credentials in the publicly inlined namespace.
const unsafe=Object.keys(process.env).filter(name=>/^NEXT_PUBLIC_.*(?:SERVICE_ROLE|SECRET_KEY|PRIVATE_KEY|PASSWORD)/i.test(name));
if(unsafe.length)throw new Error('Unsafe public-prefixed privileged environment variable detected; remove it before building.');
/** @type {import('next').NextConfig} */
const config={poweredByHeader:false,reactStrictMode:true,async redirects(){return ['/signin','/signup','/demo','/properties/:path*','/tenants','/leases'].map(source=>({source,destination:'/',permanent:false}));},async headers(){return [{source:'/:path*',headers:[{key:'X-Content-Type-Options',value:'nosniff'},{key:'Referrer-Policy',value:'no-referrer'},{key:'X-Frame-Options',value:'DENY'},{key:'Permissions-Policy',value:'camera=(), microphone=(), geolocation=()'}]}];}};
export default config;
