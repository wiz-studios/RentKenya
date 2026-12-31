import {NextRequest,NextResponse} from 'next/server';
import {randomBytes} from 'node:crypto';
export function proxy(request:NextRequest){
 const nonce=randomBytes(18).toString('base64');
 const dev=process.env.NODE_ENV!=='production';
 const csp=["default-src 'self'","script-src 'self' 'nonce-"+nonce+"' 'strict-dynamic'"+(dev?" 'unsafe-eval'":""),"style-src 'self' 'unsafe-inline'","connect-src 'self' https://epatonritlvwlgsmacin.supabase.co"+(dev?" ws://localhost:* ws://127.0.0.1:*":""),"img-src 'self' data:","font-src 'self' data:","object-src 'none'","base-uri 'none'","frame-ancestors 'none'","form-action 'self'"].join('; ');
 const requestHeaders=new Headers(request.headers);requestHeaders.set('x-nonce',nonce);requestHeaders.set('Content-Security-Policy',csp);
 const response=NextResponse.next({request:{headers:requestHeaders}});response.headers.set('Content-Security-Policy',csp);response.headers.set('Cache-Control','private, no-store');return response;
}
export const config={matcher:['/((?!_next/static|_next/image|favicon.ico).*)']};
