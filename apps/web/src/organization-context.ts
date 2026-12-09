import { useOutletContext } from 'react-router-dom';
import type { Organization } from './api';

export type OrgContext = { org: Organization; orgId: string };
export const useOrg = () => useOutletContext<OrgContext>();
