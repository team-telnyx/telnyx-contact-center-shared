import { Suspense } from 'react';
import WorkforceWorkspace from '@/components/workforce/Workspace';
import { Loading } from '@/components/workforce/shared';
export default function WorkforcePage(){return <Suspense fallback={<Loading/>}><WorkforceWorkspace/></Suspense>;}
