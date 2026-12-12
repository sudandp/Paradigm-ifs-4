import { useEffect, useState } from 'react';
import { supabase } from '../services/supabase';
import { getProxyUrl } from '../utils/fileUrl';

export interface CompanyLetterhead {
  name: string;
  address: string;
  logoUrl: string | null;
  gstNumber: string;
  cinNumber: string;
}

const SOUTHWALL_FALLBACK = {
  name: 'SOUTHWALL SECURITY LLP',
  address: '198, 2nd Floor, CMH Road, Indiranagar, Bangalore – 560038',
};
const PARADIGM_FALLBACK = {
  name: 'PARADIGM INTEGRATED FACILITY SERVICES PVT LTD',
  address: '',
};

/**
 * Letterhead (name, address, logo, GSTIN, CIN) of the company an onboarding record belongs to,
 * read from the `companies` master (Client Management) by the record's saved company id, or by its
 * saved company name. Falls back to the SouthWall / Paradigm defaults while loading or if not found.
 */
export function useCompanyLetterhead(data: any, isSouthWall: boolean): CompanyLetterhead {
  const org = data?.organization || {};
  const companyId: string = org.companyId || org.company_id || data?.companyId || data?.company_id || '';
  const companyName: string = org.companyName || org.company_name || data?.companyName || data?.company_name || '';
  const [record, setRecord] = useState<any | null>(null);

  useEffect(() => {
    let cancelled = false;
    setRecord(null);
    if (!companyId && !companyName) return;
    (async () => {
      const cols = 'id, name, address, logo_url, gst_number, cin_number';
      let found: any = null;
      if (companyId) {
        const { data: byId } = await supabase.from('companies').select(cols).eq('id', companyId).maybeSingle();
        found = byId;
      }
      if (!found && companyName) {
        const { data: byName } = await supabase.from('companies').select(cols).ilike('name', companyName.trim()).limit(1);
        found = byName?.[0] || null;
      }
      if (!cancelled) setRecord(found);
    })().catch(() => { /* keep the fallback letterhead */ });
    return () => { cancelled = true; };
  }, [companyId, companyName]);

  const fallback = isSouthWall ? SOUTHWALL_FALLBACK : PARADIGM_FALLBACK;
  return {
    name: (record?.name || companyName || fallback.name).toUpperCase(),
    address: record?.address || (companyName || companyId ? '' : fallback.address) || (isSouthWall ? SOUTHWALL_FALLBACK.address : ''),
    logoUrl: record?.logo_url ? (getProxyUrl(record.logo_url) || null) : null,
    gstNumber: record?.gst_number || '',
    cinNumber: record?.cin_number || '',
  };
}
