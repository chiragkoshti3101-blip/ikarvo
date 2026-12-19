import type { Metadata } from 'next';
import Workspace from '@/components/Workspace';
import ClientOnly from '@/components/ClientOnly';
export const metadata: Metadata = { title: 'Workspace' };
export default function AppPage() { return <ClientOnly><Workspace /></ClientOnly>; }
