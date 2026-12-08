import React, { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { useOnboardingStore, isSouthWallCompany } from '../../store/onboardingStore';
import { useEnrollmentRulesStore } from '../../store/enrollmentRulesStore';
import { api, offlineDb } from '../../services/api';
import type { OrganizationGroup, Organization, SiteStaffDesignation } from '../../types';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import { Loader2, Building, ArrowRight, ArrowLeft, MapPin, Plus, X } from 'lucide-react';
import { format } from 'date-fns';
import { useAuthStore } from '../../store/authStore';
import LoadingScreen from '../../components/ui/LoadingScreen';
import MobileTopBar from '../../components/navigation/MobileTopBar';
import MobileBottomSheetSelect from '../../components/ui/MobileBottomSheetSelect';

const SelectOrganization = () => {
    const navigate = useNavigate();
    const { updateOrganization, updatePersonal } = useOnboardingStore();
    const { enforceManpowerLimit, manpowerLimitRule, fetchRules } = useEnrollmentRulesStore();
    const { user } = useAuthStore();

    const [isLoading, setIsLoading] = useState(true);
    const [groups, setGroups] = useState<OrganizationGroup[]>([]);
    const [organizations, setOrganizations] = useState<Organization[]>([]);
    const [siteStaffDesignations, setSiteStaffDesignations] = useState<SiteStaffDesignation[]>([]);

    const initialOrg = useOnboardingStore.getState().data.organization;

    // Cascade state
    const [selectedGroupId, setSelectedGroupId] = useState(initialOrg?.groupId || '');
    const [selectedLocation, setSelectedLocation] = useState(initialOrg?.location || '');
    const [selectedCompanyId, setSelectedCompanyId] = useState(initialOrg?.companyId || '');
    const [selectedEntityId, setSelectedEntityId] = useState(
        initialOrg?.entityId || (initialOrg?.organizationId && !initialOrg.organizationId.startsWith('manual_') ? initialOrg.organizationId : '')
    );
    const [isManualSite, setIsManualSite] = useState(
        !!(initialOrg?.organizationId && initialOrg.organizationId.startsWith('manual_'))
    );
    const [manualSiteName, setManualSiteName] = useState(
        initialOrg?.organizationId && initialOrg.organizationId.startsWith('manual_') ? (initialOrg.site || initialOrg.organizationName || '') : ''
    );
    const [selectedDesignation, setSelectedDesignation] = useState(initialOrg?.designation || '');
    const [isManualDesignation, setIsManualDesignation] = useState(false);
    const [manualDesignationName, setManualDesignationName] = useState('');
    const [designationsForSite, setDesignationsForSite] = useState<SiteStaffDesignation[]>([]);

    const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
    const [manpowerStatus, setManpowerStatus] = useState({ isOverLimit: false, message: '' });

    const isMobileView = isMobile || user?.role === 'field_staff';

    useEffect(() => {
        const handleResize = () => setIsMobile(window.innerWidth < 768);
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    useEffect(() => {
        const fetchData = async () => {
            setIsLoading(true);
            try {
                const [structureRes, orgsRes, designationsRes] = await Promise.allSettled([
                    api.getOrganizationStructure(),
                    api.getOrganizations(),
                    api.getSiteStaffDesignations(),
                    fetchRules().catch(() => null),
                ]);

                let structure = structureRes.status === 'fulfilled' && Array.isArray(structureRes.value) ? structureRes.value : [];
                let orgs = orgsRes.status === 'fulfilled' && Array.isArray(orgsRes.value) ? orgsRes.value : [];
                let designations = designationsRes.status === 'fulfilled' && Array.isArray(designationsRes.value) ? designationsRes.value : [];

                // 1. Structure fallback: if empty, try offlineDb cache
                if (structure.length === 0) {
                    const cachedStruct = await offlineDb.getCache('organization_structure');
                    if (cachedStruct && Array.isArray(cachedStruct) && cachedStruct.length > 0) {
                        structure = cachedStruct;
                    }
                }

                // 2. Organizations fallback: if empty, try offlineDb cache
                if (orgs.length === 0) {
                    const cachedOrgs = await offlineDb.getCache('organizations');
                    if (cachedOrgs && Array.isArray(cachedOrgs) && cachedOrgs.length > 0) {
                        orgs = cachedOrgs;
                    }
                }

                // 3. Designations fallback: if empty, try offlineDb cache or initial_app_data
                if (designations.length === 0) {
                    const cachedDesigs = await offlineDb.getCache('site_staff_designations');
                    if (cachedDesigs && Array.isArray(cachedDesigs) && cachedDesigs.length > 0) {
                        designations = cachedDesigs;
                    } else {
                        const initData = await offlineDb.getCache('initial_app_data');
                        if (initData?.settings?.siteStaffDesignations && Array.isArray(initData.settings.siteStaffDesignations)) {
                            designations = initData.settings.siteStaffDesignations;
                        }
                    }
                }

                // 4. Synthesize structure from cached organizations if structure is empty or has hollow groups (no companies)
                const isStructureHollow = structure.length === 0 || structure.every((g: any) => !g.companies || g.companies.length === 0);
                if (isStructureHollow && orgs.length > 0) {
                    const sites = orgs.map((o: any) => ({
                        id: o.id,
                        name: o.name || o.shortName || 'Site',
                        location: o.city || 'Bangalore',
                        organizationId: o.id,
                    }));
                    structure = [{
                        id: 'group_1774003567612',
                        name: 'AP Group',
                        companies: [
                            {
                                id: 'comp_1774006215885',
                                name: 'PARADIGM INTEGRATED FACILITY SERVICES PVT LTD',
                                groupId: 'group_1774003567612',
                                location: 'Bangalore',
                                entities: sites.filter((s: any) => (s.location || '').toLowerCase().includes('bang') || !(s.location || '').toLowerCase().includes('hyd')),
                            },
                            {
                                id: 'comp_1775122124670',
                                name: 'PARADIGM INTEGRATED FACILITY SERVICES PVT LTD',
                                groupId: 'group_1774003567612',
                                location: 'Hyderabad',
                                entities: sites.filter((s: any) => (s.location || '').toLowerCase().includes('hyd')),
                            }
                        ],
                        locations: ['Bangalore', 'Hyderabad'],
                    }];
                }

                setGroups(structure);
                setOrganizations(orgs);
                setSiteStaffDesignations(designations);
            } catch (error) {
                console.error('Failed to fetch organization structure', error);
            } finally {
                setIsLoading(false);
            }
        };
        fetchData();
    }, [fetchRules]);

    // ── Cascade derivations ────────────────────────────────────────────────

    // Deduplicate groups by normalized name
    const uniqueGroups = useMemo(() => {
        const seen = new Set<string>();
        return groups.filter(g => {
            const key = g.name.toLowerCase().replace(/[^a-z0-9]/g, '');
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }, [groups]);

    const selectedGroup = useMemo(
        () => groups.find(g => g.id === selectedGroupId),
        [groups, selectedGroupId]
    );

    // All companies in the selected group
    const allGroupCompanies = useMemo(() => selectedGroup?.companies || [], [selectedGroup]);

    // Unique locations extracted from company.location field with multi-tier fallback
    const availableLocations = useMemo(() => {
        // Tier 1: Locations from companies assigned to the selected group
        const locs = allGroupCompanies
            .map(c => (c.location || '').trim())
            .filter(Boolean);
        const uniqueCompanyLocs = [...new Set(locs)];
        if (uniqueCompanyLocs.length > 0) {
            return uniqueCompanyLocs.sort();
        }

        // Tier 2: Group's declared locations
        if (selectedGroup?.locations && Array.isArray(selectedGroup.locations) && selectedGroup.locations.length > 0) {
            const groupLocs = selectedGroup.locations.map(l => (l || '').trim()).filter(Boolean);
            if (groupLocs.length > 0) return [...new Set(groupLocs)].sort();
        }

        // Tier 3: Locations from organizations / sites
        const orgLocs = organizations.map(o => ((o as any).city || (o as any).location || '').trim()).filter(Boolean);
        if (orgLocs.length > 0) {
            return [...new Set(orgLocs)].sort();
        }

        // Tier 4: Standard default operating locations
        return ['Bangalore', 'Hyderabad'];
    }, [allGroupCompanies, selectedGroup, organizations]);

    // Companies filtered by selected location with graceful fallback
    const locationFilteredCompanies = useMemo(() => {
        if (!selectedLocation) return [];
        const filtered = allGroupCompanies.filter(
            c => (c.location || '').trim().toLowerCase() === selectedLocation.trim().toLowerCase()
        );
        // If no company specifically matched this location, show all group companies rather than zero
        if (filtered.length === 0 && allGroupCompanies.length > 0) {
            return allGroupCompanies;
        }
        return filtered;
    }, [allGroupCompanies, selectedLocation]);

    const selectedCompany = useMemo(
        () => locationFilteredCompanies.find(c => c.id === selectedCompanyId),
        [locationFilteredCompanies, selectedCompanyId]
    );

    // Sites / entities for the selected company
    // Closed / contract-over sites (isActive === false) are hidden, except the one an
    // existing submission is already linked to, so editing it keeps its site.
    const entities = useMemo(() => {
        const all = selectedCompany?.entities || [];
        const keepId = initialOrg?.entityId || initialOrg?.organizationId;
        return all.filter(e => e.isActive !== false || (!!keepId && (e.id === keepId || e.organizationId === keepId)));
    }, [selectedCompany, initialOrg?.entityId, initialOrg?.organizationId]);

    const siteIsSelected = isManualSite ? !!manualSiteName.trim() : !!selectedEntityId;

    // ── Auto-select when only 1 option exists ──────────────────────────────
    // If only one option exists at any tier, auto-select it; if multiple, user selects.

    // 1. Group: auto-select if only 1 group exists
    useEffect(() => {
        if (uniqueGroups.length === 1 && selectedGroupId !== uniqueGroups[0].id) {
            setSelectedGroupId(uniqueGroups[0].id);
        }
    }, [uniqueGroups, selectedGroupId]);

    // 2. Location: auto-select if only 1 location exists for the selected group
    useEffect(() => {
        if (selectedGroupId && availableLocations.length === 1 && selectedLocation !== availableLocations[0]) {
            setSelectedLocation(availableLocations[0]);
        }
    }, [selectedGroupId, availableLocations, selectedLocation]);

    // 3. Company: auto-select if only 1 company exists for the selected location
    useEffect(() => {
        if (selectedLocation && locationFilteredCompanies.length === 1 && selectedCompanyId !== locationFilteredCompanies[0].id) {
            setSelectedCompanyId(locationFilteredCompanies[0].id);
        }
    }, [selectedLocation, locationFilteredCompanies, selectedCompanyId]);

    // 4. Client / Site: auto-select if only 1 entity exists for the selected company
    useEffect(() => {
        if (selectedCompanyId && !isManualSite && entities.length === 1 && selectedEntityId !== entities[0].id) {
            setSelectedEntityId(entities[0].id);
        }
    }, [selectedCompanyId, entities, selectedEntityId, isManualSite]);

    // Restore selected client / site from initialOrg once entities list loads
    useEffect(() => {
        if (entities.length > 0 && (!selectedEntityId || !entities.some(e => e.id === selectedEntityId))) {
            const match = entities.find(e => 
                (initialOrg?.entityId && e.id === initialOrg.entityId) ||
                (initialOrg?.organizationId && (e.id === initialOrg.organizationId || e.organizationId === initialOrg.organizationId)) ||
                (initialOrg?.site && e.name.toLowerCase() === initialOrg.site.toLowerCase()) ||
                (initialOrg?.organizationName && e.name.toLowerCase() === initialOrg.organizationName.toLowerCase())
            );
            if (match) {
                setSelectedEntityId(match.id);
            }
        }
    }, [entities, selectedEntityId, initialOrg]);

    // 5. Designation: auto-select if only 1 designation exists for the selected site
    useEffect(() => {
        if (siteIsSelected && !isManualDesignation && designationsForSite.length === 1 && selectedDesignation !== designationsForSite[0].designation) {
            setSelectedDesignation(designationsForSite[0].designation);
        }
    }, [siteIsSelected, designationsForSite, selectedDesignation, isManualDesignation]);

    // Designations unlock once a site (or manual site) is chosen
    useEffect(() => {
        const selectedEntity = entities.find(e => e.id === selectedEntityId);
        const hasSite = !!selectedEntity || isManualSite;

        if (hasSite) {
            let verificationData = selectedEntity?.verificationData || (selectedEntity as any)?.verification_data;
            if (typeof verificationData === 'string') {
                try {
                    verificationData = JSON.parse(verificationData);
                } catch (e) {
                    console.error('Failed to parse verificationData', e);
                }
            }

            let list: SiteStaffDesignation[] = [];
            if (verificationData?.categories) {
                // Extract unique roles from the site's verificationData configuration
                const rolesMap = new Map<string, SiteStaffDesignation>();
                let roleIdCounter = 1;
                verificationData.categories.forEach((cat: any) => {
                    cat.roles?.forEach((role: any) => {
                        const roleName = role.roleName || role.role_name;
                        if (roleName && !rolesMap.has(roleName)) {
                            rolesMap.set(roleName, {
                                id: `role_${roleIdCounter++}`,
                                designation: roleName,
                                department: cat.name || '',
                                permanentId: '',
                                temporaryId: '',
                            });
                        }
                    });
                });
                list = Array.from(rolesMap.values());
            } else {
                // Default fallback: show all site staff designations and append common back-office designations
                const rolesMap = new Map<string, SiteStaffDesignation>();
                siteStaffDesignations.forEach(d => {
                    rolesMap.set(d.designation, d);
                });

                // Add common back-office designations (Admin, HR, Finance, etc.)
                const commonBackOffice = ['Admin', 'HR', 'Finance', 'Ops manager', 'Field Staff', 'Administrator'];
                let addIdCounter = 1;
                commonBackOffice.forEach(desig => {
                    if (!rolesMap.has(desig)) {
                        rolesMap.set(desig, {
                            id: `bo_${addIdCounter++}`,
                            designation: desig,
                            department: 'Back Office',
                            permanentId: '',
                            temporaryId: '',
                        });
                    }
                });
                list = Array.from(rolesMap.values());
            }

            setDesignationsForSite(list);

            // Preserve existing selection if valid, or fall back to store initial designation
            setSelectedDesignation(prev => {
                const target = prev || initialOrg?.designation || '';
                if (target && list.some(d => d.designation.toLowerCase() === target.toLowerCase())) {
                    return list.find(d => d.designation.toLowerCase() === target.toLowerCase())!.designation;
                }
                if (isManualDesignation && target) return target;
                if (list.length === 1) return list[0].designation;
                return target;
            });
        } else {
            setDesignationsForSite([]);
            setSelectedDesignation('');
        }
    }, [selectedEntityId, entities, siteStaffDesignations, isManualSite, initialOrg?.designation, isManualDesignation]);

    // Manpower limit check
    useEffect(() => {
        const checkManpower = async () => {
            setManpowerStatus({ isOverLimit: false, message: '' });
            if (!selectedEntityId || !enforceManpowerLimit || isManualSite) return;

            const selectedEntity = entities.find(e => e.id === selectedEntityId);
            const orgId = selectedEntity?.organizationId;
            if (!orgId) return;

            const organization = organizations.find(o => o.id === orgId);
            const approvedCount = organization?.manpowerApprovedCount;

            if (approvedCount === undefined || approvedCount === null) {
                setManpowerStatus({ isOverLimit: false, message: 'Manpower limit not set for this site.' });
                return;
            }
            try {
                const submissions = await api.getVerificationSubmissions();
                const currentCount = submissions.filter(
                    s => s.organizationId === orgId && (s.status === 'verified' || s.status === 'pending')
                ).length;
                if (currentCount >= approvedCount) {
                    setManpowerStatus({ isOverLimit: true, message: `Manpower limit of ${approvedCount} reached (${currentCount} deployed).` });
                } else {
                    setManpowerStatus({ isOverLimit: false, message: `Manpower: ${currentCount} / ${approvedCount} deployed.` });
                }
            } catch {
                setManpowerStatus({ isOverLimit: false, message: 'Could not verify manpower count.' });
            }
        };
        checkManpower();
    }, [selectedEntityId, organizations, entities, enforceManpowerLimit, isManualSite]);

    // ── Handlers ──────────────────────────────────────────────────────────

    const resetFromGroup = () => { setSelectedLocation(''); setSelectedCompanyId(''); setSelectedEntityId(''); setIsManualSite(false); setManualSiteName(''); setSelectedDesignation(''); };
    const resetFromLocation = () => { setSelectedCompanyId(''); setSelectedEntityId(''); setIsManualSite(false); setManualSiteName(''); setSelectedDesignation(''); };
    const resetFromCompany = () => { setSelectedEntityId(''); setIsManualSite(false); setManualSiteName(''); setSelectedDesignation(''); };

    const handleContinue = () => {
        // Resolve designation details — may be undefined for manual entries
        const designationDetails = siteStaffDesignations.find(d => d.designation === selectedDesignation);
        const department = designationDetails?.department || '';
        const salary = designationDetails?.monthlySalary || null;

        const groupName = selectedGroup?.name || '';
        const companyObj = allGroupCompanies.find(c => c.id === selectedCompanyId);
        const companyName = companyObj?.name || '';

        if (isManualSite) {
            if (!manualSiteName.trim() || !selectedDesignation.trim()) return;
            const combinedName = `${groupName} ${companyName} ${manualSiteName} ${department} ${selectedDesignation}`.trim();
            const isSW = isSouthWallCompany(combinedName);
            const currentEmpId = useOnboardingStore.getState().data.personal?.employeeId || '';
            const numPart = currentEmpId.replace(/^[A-Za-z]+-/, '') || `${Math.floor(1000 + Math.random() * 9000)}`;
            const targetEmpId = `${isSW ? 'SW' : 'PARA'}-${numPart}`;

            const manualId = `manual_${Date.now()}`;
            updateOrganization({
                organizationId: manualId,
                organizationName: manualSiteName.trim(),
                entityId: manualId,
                companyName: companyName || (isSW ? 'SOUTHWALL SECURITY LLP' : 'Paradigm Services'),
                companyId: selectedCompanyId || (isSW ? 'comp_1774527590821' : ''),
                joiningDate: format(new Date(), 'yyyy-MM-dd'),
                workType: 'Full-time',
                designation: selectedDesignation.trim(),
                department,
                defaultSalary: salary,
                site: manualSiteName.trim(),
                groupId: selectedGroupId,
                location: selectedLocation,
            });
            updatePersonal({ salary, employeeId: targetEmpId });
            navigate('/onboarding/pre-upload');
            return;
        }

        const selectedEntity = entities.find(e => e.id === selectedEntityId);
        if (!selectedEntity || !selectedDesignation.trim()) return;

        let organization = organizations.find(o => o.id === (selectedEntity.organizationId || selectedEntity.id));

        if (!organization && (selectedEntity.organizationId || selectedEntity.id)) {
            organization = {
                id: selectedEntity.organizationId || selectedEntity.id,
                shortName: selectedEntity.name,
                fullName: selectedEntity.name,
                address: selectedEntity.registeredAddress || '',
            } as Organization;
        }

        if (organization) {
            const combinedName = `${groupName} ${companyName} ${organization.shortName || ''} ${organization.fullName || ''} ${department} ${selectedDesignation}`.trim();
            const isSW = isSouthWallCompany(combinedName);
            const currentEmpId = useOnboardingStore.getState().data.personal?.employeeId || '';
            const numPart = currentEmpId.replace(/^[A-Za-z]+-/, '') || `${Math.floor(1000 + Math.random() * 9000)}`;
            const targetEmpId = `${isSW ? 'SW' : 'PARA'}-${numPart}`;

            updateOrganization({
                organizationId: organization.id,
                organizationName: organization.shortName,
                site: organization.shortName || selectedEntity.name,
                entityId: selectedEntity.id,
                companyName: companyName || (isSW ? 'SOUTHWALL SECURITY LLP' : 'Paradigm Services'),
                companyId: selectedCompanyId || (isSW ? 'comp_1774527590821' : ''),
                joiningDate: format(new Date(), 'yyyy-MM-dd'),
                workType: 'Full-time',
                designation: selectedDesignation.trim(),
                department: department || 'Operations',
                defaultSalary: salary,
                groupId: selectedGroupId,
                location: selectedLocation,
            });
            updatePersonal({ salary, employeeId: targetEmpId });
            navigate('/onboarding/pre-upload');
        }
    };

    if (isLoading) {
        return (
            <div className="flex justify-center items-center h-96">
      <MobileTopBar title="SELECT ORGANIZATION" parentPath="/onboarding" />
                <Loader2 className="h-8 w-8 animate-spin text-accent" />
            </div>
        );
    }

    const canContinue = !siteIsSelected || !selectedDesignation ||
        (!isManualSite && manpowerStatus.isOverLimit && manpowerLimitRule === 'block');

    // ── Mobile View ───────────────────────────────────────────────────────
    if (isMobileView) {
        return (
            <div className="h-full flex flex-col">
                <header className="p-4 flex-shrink-0 flex items-center gap-4 fo-mobile-header text-white">
                    <button onClick={() => navigate('/onboarding')} aria-label="Go back" className="text-white">
                        <ArrowLeft className="h-6 w-6" />
                    </button>
                    <h1 className="text-xl font-bold">New Enrollment</h1>
                </header>

                <main className="flex-1 overflow-y-auto p-4 pb-36">
                    <div className="bg-card rounded-2xl p-6 space-y-6">
                        <div className="text-center">
                            <div className="inline-block bg-accent-light p-3 rounded-full mb-2">
                                <Building className="h-8 w-8 text-accent-dark" />
                            </div>
                            <h2 className="text-xl font-bold text-primary-text">Select Site</h2>
                            <p className="text-sm text-gray-400">Choose the client and site for the new employee.</p>
                        </div>

                        <div className="space-y-4">
                            {/* Company Group - Fixed to AP Group (No dropdown) */}
                            <div className="space-y-1.5">
                                <label className="block text-xs font-bold text-gray-400 uppercase tracking-wider">
                                    Company Group
                                </label>
                                <div className="w-full px-3.5 py-3 rounded-xl border border-border bg-card/60 flex items-center justify-between">
                                    <div className="flex items-center gap-2.5">
                                        <Building className="h-4 w-4 text-accent" />
                                        <span className="font-semibold text-primary-text text-sm">
                                            {selectedGroup?.name || 'AP Group'}
                                        </span>
                                    </div>
                                    <span className="px-2 py-0.5 text-[11px] font-bold tracking-wider rounded bg-accent/10 text-accent border border-accent/20 uppercase">
                                        Default
                                    </span>
                                </div>
                            </div>

                            {/* Location */}
                            <MobileBottomSheetSelect
                                label="Location"
                                id="location-mobile"
                                icon={<MapPin className="h-4 w-4" />}
                                value={selectedLocation}
                                onChange={val => {
                                    setSelectedLocation(val);
                                    resetFromLocation();
                                }}
                                disabled={!selectedGroupId}
                                options={availableLocations.map(loc => ({
                                    value: loc,
                                    label: loc
                                }))}
                                placeholder={!selectedGroupId ? "Select Group first" : "Select a Location"}
                                sheetTitle="Select Location"
                            />

                            {/* Company */}
                            <MobileBottomSheetSelect
                                label="Company"
                                id="company-mobile"
                                value={selectedCompanyId}
                                onChange={val => {
                                    setSelectedCompanyId(val);
                                    resetFromCompany();
                                }}
                                disabled={!selectedLocation}
                                options={locationFilteredCompanies.map(c => ({
                                    value: c.id,
                                    label: c.name
                                }))}
                                placeholder={!selectedLocation ? "Select Location first" : "Select a Company"}
                                sheetTitle="Select Company"
                            />

                            {/* Client / Site */}
                            {!isManualSite ? (
                                <MobileBottomSheetSelect
                                    label="Client / Site"
                                    id="entity-mobile"
                                    value={selectedEntityId}
                                    onChange={val => setSelectedEntityId(val)}
                                    disabled={!selectedCompanyId}
                                    options={entities.map(e => ({
                                        value: e.id,
                                        label: e.name
                                    }))}
                                    placeholder={!selectedCompanyId ? "Select Company first" : "Select a Client / Site"}
                                    sheetTitle="Select Client / Site"
                                    allowManual={!!selectedCompanyId}
                                    onManualClick={() => {
                                        setIsManualSite(true);
                                        setSelectedEntityId('');
                                    }}
                                    manualLabel="Can't find the site? Add manually"
                                />
                            ) : (
                                <div className="space-y-2">
                                    <label className="block text-xs font-bold text-slate-400 dark:text-white/70 uppercase tracking-wider">
                                        Client / Site (Manual Entry)
                                    </label>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="text"
                                            value={manualSiteName}
                                            onChange={e => setManualSiteName(e.target.value)}
                                            placeholder="Type client/site name..."
                                            className="form-input flex-1 !bg-[#041b0f] !border-[#134426] text-white"
                                            autoFocus
                                        />
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setIsManualSite(false);
                                                setManualSiteName('');
                                            }}
                                            className="text-gray-400 hover:text-red-400 p-2"
                                        >
                                            <X className="h-4 w-4" />
                                        </button>
                                    </div>
                                    <p className="text-xs text-amber-400">⚠ Manual entry — this site is not in the system.</p>
                                </div>
                            )}

                            {/* Designation */}
                            {!isManualDesignation ? (
                                <MobileBottomSheetSelect
                                    label="Designation"
                                    id="designation-mobile"
                                    value={selectedDesignation}
                                    onChange={val => setSelectedDesignation(val)}
                                    disabled={!siteIsSelected}
                                    options={designationsForSite.map(d => ({
                                        value: d.designation,
                                        label: d.designation
                                    }))}
                                    placeholder={!siteIsSelected ? "Select Site first" : "Select a Designation"}
                                    sheetTitle="Select Designation"
                                    allowManual={siteIsSelected}
                                    onManualClick={() => {
                                        setIsManualDesignation(true);
                                        setSelectedDesignation('');
                                    }}
                                    manualLabel="Not listed? Add manually"
                                />
                            ) : (
                                <div className="space-y-2">
                                    <label className="block text-xs font-bold text-slate-400 dark:text-white/70 uppercase tracking-wider">
                                        Designation (Manual Entry)
                                    </label>
                                    <div className="flex items-center gap-2">
                                        <input
                                            type="text"
                                            value={manualDesignationName}
                                            onChange={e => {
                                                setManualDesignationName(e.target.value);
                                                setSelectedDesignation(e.target.value);
                                            }}
                                            placeholder="Type designation name..."
                                            className="form-input flex-1 !bg-[#041b0f] !border-[#134426] text-white"
                                            autoFocus
                                        />
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setIsManualDesignation(false);
                                                setManualDesignationName('');
                                                setSelectedDesignation('');
                                            }}
                                            className="text-gray-400 hover:text-red-400 p-2"
                                        >
                                            <X className="h-4 w-4" />
                                        </button>
                                    </div>
                                    <p className="text-xs text-amber-400">⚠ Manual entry — this designation is not in the system.</p>
                                </div>
                            )}

                            {manpowerStatus.message && (
                                <div className={`text-sm p-3 rounded-lg ${manpowerStatus.isOverLimit ? 'bg-red-900/50 text-red-300 border border-red-500/50' : 'bg-green-900/50 text-green-300 border border-green-500/50'}`}>
                                    {manpowerStatus.message}
                                </div>
                            )}
                        </div>
                    </div>
                </main>

                <footer className="p-4 flex-shrink-0 flex items-center justify-between gap-4 bg-[#03130a]/95 backdrop-blur-md border-t border-white/10 shadow-lg" style={{ paddingBottom: "calc(max(1rem, max(var(--safe-area-inset-bottom, 0px), env(safe-area-inset-bottom, 0px))) + 0.25rem)" }}>
                    <button onClick={() => navigate('/onboarding')} className="fo-btn-secondary px-6 py-3 rounded-xl font-bold">Back</button>
                    <button
                        onClick={handleContinue}
                        disabled={canContinue}
                        className="fo-btn-primary flex-1 py-3 px-4 rounded-xl font-bold text-base flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed shadow-md shadow-accent/20"
                    >
                        Continue
                    </button>
                </footer>
            </div>
        );
    }

    if (isLoading) {
        return <LoadingScreen message="Loading page data..." />;
    }

    // ── Desktop View ──────────────────────────────────────────────────────
    return (
        <div className="p-4 md:p-0">
            <div className="bg-card p-8 rounded-xl shadow-card w-full">
                <div className="flex items-center mb-6">
                    <div className="bg-accent-light p-3 rounded-full mr-4">
                        <Building className="h-8 w-8 text-accent-dark" />
                    </div>
                    <div>
                        <h2 className="text-2xl font-bold text-primary-text">Select Site</h2>
                        <p className="text-muted">Choose the client and site for the new employee.</p>
                    </div>
                </div>

                <div className="space-y-6">

                    {/* ── 1. Company Group ───────────────────────────────── */}
                    <div className="space-y-1.5">
                        <label className="block text-sm font-medium text-primary-text">
                            Company Group
                        </label>
                        <div className="w-full px-3.5 py-2.5 rounded-lg border border-border bg-card/60 flex items-center justify-between">
                            <div className="flex items-center gap-2">
                                <Building className="h-4 w-4 text-accent" />
                                <span className="font-semibold text-primary-text text-sm">
                                    {selectedGroup?.name || 'AP Group'}
                                </span>
                            </div>
                            <span className="px-2 py-0.5 text-xs font-semibold rounded bg-accent/10 text-accent border border-accent/20 uppercase">
                                Default
                            </span>
                        </div>
                    </div>

                    {/* ── 2. Location (from company.location in DB) ──────── */}
                    <Select
                        label="Location"
                        id="location"
                        value={selectedLocation}
                        onChange={e => { setSelectedLocation(e.target.value); resetFromLocation(); }}
                        disabled={!selectedGroupId}
                    >
                        {availableLocations.length !== 1 && <option value="">-- Select a Location --</option>}
                        {availableLocations.map(loc => (
                            <option key={loc} value={loc}>{loc}</option>
                        ))}
                    </Select>

                    {/* ── 3. Company (filtered by location) ─────────────── */}
                    <Select
                        label="Company"
                        id="company"
                        value={selectedCompanyId}
                        onChange={e => { setSelectedCompanyId(e.target.value); resetFromCompany(); }}
                        disabled={!selectedLocation}
                    >
                        {locationFilteredCompanies.length !== 1 && <option value="">-- Select a Company --</option>}
                        {locationFilteredCompanies.map(c => (
                            <option key={c.id} value={c.id}>{c.name}</option>
                        ))}
                    </Select>

                    {/* ── 4. Client / Site (with manual fallback) ────────── */}
                    <div className="space-y-2">
                        <label className="block text-sm font-medium text-primary-text">
                            Client / Site
                        </label>

                        {!isManualSite ? (
                            <>
                                <select
                                    id="entity"
                                    value={selectedEntityId}
                                    onChange={e => setSelectedEntityId(e.target.value)}
                                    disabled={!selectedCompanyId}
                                    className="form-select w-full pl-3 pr-8 py-2 rounded-lg border border-border bg-input text-primary-text text-sm focus:outline-none focus:ring-2 focus:ring-accent/40 appearance-none disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {entities.length !== 1 && <option value="">-- Select a Client/Site --</option>}
                                    {entities.map(entity => (
                                        <option key={entity.id} value={entity.id}>{entity.name}</option>
                                    ))}
                                </select>
                                {selectedCompanyId && (
                                    <button
                                        type="button"
                                        onClick={() => { setIsManualSite(true); setSelectedEntityId(''); }}
                                        className="inline-flex items-center gap-1.5 text-xs text-accent hover:text-accent-dark font-medium transition-colors"
                                    >
                                        <Plus className="h-3.5 w-3.5" />
                                        Site not listed? Add it manually
                                    </button>
                                )}
                            </>
                        ) : (
                            <div className="space-y-2">
                                <div className="flex items-center gap-2">
                                    <div className="relative flex-1">
                                        <Building className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted pointer-events-none" />
                                        <input
                                            id="manual-site"
                                            type="text"
                                            value={manualSiteName}
                                            onChange={e => setManualSiteName(e.target.value)}
                                            placeholder="Type the client / site name..."
                                            className="w-full pl-9 pr-3 py-2 rounded-lg border border-accent/60 bg-input text-primary-text text-sm focus:outline-none focus:ring-2 focus:ring-accent/40"
                                            autoFocus
                                        />
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => { setIsManualSite(false); setManualSiteName(''); setSelectedDesignation(''); }}
                                        title="Cancel manual entry"
                                        className="p-2 rounded-lg border border-border text-muted hover:border-red-400 hover:text-red-500 transition-colors"
                                    >
                                        <X className="h-4 w-4" />
                                    </button>
                                </div>
                                <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                                    <span className="text-amber-500 text-base leading-none mt-0.5">⚠</span>
                                    <p className="text-xs text-amber-700">
                                        <strong>Manual entry</strong> — this site is not registered in the system. It will be saved as-is and may need to be verified later.
                                    </p>
                                </div>
                            </div>
                        )}
                    </div>

                    {/* ── 5. Designation (with manual entry fallback) ────── */}
                    <div className="space-y-2">
                        <label className="block text-sm font-medium text-primary-text">Designation</label>
                        {!isManualDesignation ? (
                            <>
                                <select
                                    id="designation"
                                    value={selectedDesignation}
                                    onChange={e => setSelectedDesignation(e.target.value)}
                                    disabled={!siteIsSelected}
                                    className="form-select w-full pl-3 pr-8 py-2 rounded-lg border border-border bg-input text-primary-text text-sm focus:outline-none focus:ring-2 focus:ring-accent/40 appearance-none disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {designationsForSite.length !== 1 && <option value="">-- Select a Designation --</option>}
                                    {designationsForSite.map(d => (
                                        <option key={d.id} value={d.designation}>{d.designation}</option>
                                    ))}
                                </select>
                                {siteIsSelected && (
                                    <button
                                        type="button"
                                        onClick={() => { setIsManualDesignation(true); setSelectedDesignation(''); }}
                                        className="inline-flex items-center gap-1.5 text-xs text-accent hover:text-accent-dark font-medium transition-colors"
                                    >
                                        <Plus className="h-3.5 w-3.5" />
                                        Not listed? Add it manually
                                    </button>
                                )}
                            </>
                        ) : (
                            <div className="space-y-2">
                                <div className="flex items-center gap-2">
                                    <input
                                        id="manual-designation"
                                        type="text"
                                        value={manualDesignationName}
                                        onChange={e => { setManualDesignationName(e.target.value); setSelectedDesignation(e.target.value); }}
                                        placeholder="Type the designation name..."
                                        className="w-full pl-3 pr-3 py-2 rounded-lg border border-accent/60 bg-input text-primary-text text-sm focus:outline-none focus:ring-2 focus:ring-accent/40"
                                        autoFocus
                                    />
                                    <button
                                        type="button"
                                        onClick={() => { setIsManualDesignation(false); setManualDesignationName(''); setSelectedDesignation(''); }}
                                        title="Cancel manual entry"
                                        className="p-2 rounded-lg border border-border text-muted hover:border-red-400 hover:text-red-500 transition-colors"
                                    >
                                        <X className="h-4 w-4" />
                                    </button>
                                </div>
                                <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                                    <span className="text-amber-500 text-base leading-none mt-0.5">⚠</span>
                                    <p className="text-xs text-amber-700">
                                        <strong>Manual entry</strong> — this designation is not in the master list. It will be saved as typed.
                                    </p>
                                </div>
                            </div>
                        )}
                    </div>
                </div>

                {manpowerStatus.message && (
                    <div className={`mt-4 text-sm p-3 rounded-lg ${manpowerStatus.isOverLimit ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'}`}>
                        {manpowerStatus.message}
                    </div>
                )}

                <div className="mt-8 pt-6 border-t flex justify-end">
                    <button
                        onClick={handleContinue}
                        disabled={canContinue}
                        className="btn-primary flex items-center gap-2 px-6 py-2.5 rounded-xl font-bold text-sm transition-all duration-200"
                    >
                        Continue <ArrowRight className="h-4 w-4" />
                    </button>
                </div>
            </div>
        </div>
    );
};

export default SelectOrganization;