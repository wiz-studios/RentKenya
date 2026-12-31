import type {Metadata,Viewport} from 'next';
import {headers} from 'next/headers';
import type {ReactNode} from 'react';
import '../rent-ops/workspace.css';
import '../finance/finance.css';
export const metadata:Metadata={title:'RentKenya · Property Management',description:'Manage rental properties, leases and independent payment methods with RentKenya.'};
export const viewport:Viewport={themeColor:'#0b2725',width:'device-width',initialScale:1};
export const dynamic='force-dynamic';
export default async function RootLayout({children}:{children:ReactNode}){await headers();return <html lang="en"><body>{children}</body></html>;}
