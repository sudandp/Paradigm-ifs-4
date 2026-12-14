import React, { useEffect, useState, useMemo, useRef } from 'react';
import { useForm, useWatch, Controller, type SubmitHandler, type Resolver } from 'react-hook-form';
import { useOnboardingStepHost, useOnboardingDataSource } from '../../contexts/OnboardingDataSourceContext';
import CorrectionsBanner from './CorrectionsBanner';
import { yupResolver } from '@hookform/resolvers/yup';
import * as yup from 'yup';
import { useOnboardingStore } from '../../store/onboardingStore';
import { useSettingsStore } from '../../store/settingsStore';
import type { AddressDetails, Address, ExtractedAddress } from '../../types';
import Input from '../../components/ui/Input';
import FormHeader from '../../components/onboarding/FormHeader';
import { Loader2, AlertTriangle, MapPin, ShieldAlert, CheckCircle2, FileCheck2, BadgeCheck } from 'lucide-react';
import UploadDocument from '../../components/UploadDocument';
import { useAuthStore } from '../../store/authStore';
import { PRESENT_ADDRESS_PROOF_TYPES, addressFingerprint, isBengaluruAddress } from '../../utils/addressLocality';
import VerifiedInput from '../../components/ui/VerifiedInput';
import { detectMigrantStatus, type ISMWFlags } from '../../services/ismwEngine';
import ISMWLocalAddressCapture, { type ISMWLocalAddress } from '../../components/onboarding/ISMWLocalAddressCapture';

// Fix: Removed generic type argument from yup.object
const addressSchema = yup.object({
    line1: yup.string().required('Address line 1 is required'),
    line2: yup.string().optional(),
    city: yup.string().required('City is required'),
    state: yup.string().required('State is required'),
    country: yup.string().required('Country is required'),
    pincode: yup.string().required('Pincode is required').matches(/^[1-9][0-9]{5}$/, 'Must be a valid 6-digit Indian pincode'),
    verifiedStatus: yup.object().optional(),
}).defined();

// Fix: Removed generic type argument from yup.object
export const addressDetailsSchema = yup.object({
    present: addressSchema.required(),
    permanent: addressSchema.required(),
    sameAsPresent: yup.boolean().required(),
}).defined();

const AddressDetails = () => {
    const { onValidated, setToast } = useOnboardingStepHost();
    const dataSource = useOnboardingDataSource();
    const isCandidate = dataSource.mode === 'candidate';
    const { data, updateAddress, setAddressVerifiedStatus } = useOnboardingStore();
    const { address: addressSettings } = useSettingsStore();
    const [isPincodeLoading, setIsPincodeLoading] = useState(false);
    const [pincodeError, setPincodeError] = useState('');
    const [ismwFlags, setIsmwFlags] = useState<ISMWFlags | null>(null);
    const [ismwLoading, setIsmwLoading] = useState(false);
    const [ismwLocalAddress, setIsmwLocalAddress] = useState<ISMWLocalAddress | null>(null);

    const cleanAddressLine1 = (line?: string) => (line || '')
        .replace(/^(?:Address[:\s]+)?(?:S\/O|C\/O|D\/O|W\/O|SO|CO|DO|WO)[\s:.-]+[A-Za-z\s.]{2,35}?(?:,\s*|\s+(?=(?:[0-9]{1,4}[\/\-A-Za-z]|[0-9]+|No\.?|D\.?No|Door|H\.?No|Flat|Plot|Shop|OM\s+SHAKTHI|THIRUCHI|Street|Road|Nagar|Colony)))/i, '')
        .trim();

    const uniqueAddresses = useMemo(() => {
        const list = data.address.extractedAddresses || [];
        const uniqueMap = new Map<string, ExtractedAddress & { sources: string[] }>();
        
        for (const addr of list) {
            const rawSource = addr.source || 'Document';
            const cleanSource = /aadhaar/i.test(rawSource) ? 'Aadhaar' : rawSource;
            const line1 = cleanAddressLine1(addr.line1);
            const normalized = `${(line1 || '').trim().toLowerCase()}|${(addr.line2 || '').trim().toLowerCase()}|${(addr.city || '').trim().toLowerCase()}|${(addr.state || '').trim().toLowerCase()}|${(addr.pincode || '').trim().toLowerCase()}`;
            if (uniqueMap.has(normalized)) {
                const existing = uniqueMap.get(normalized)!;
                if (!existing.sources.includes(cleanSource)) {
                    existing.sources.push(cleanSource);
                }
            } else {
                uniqueMap.set(normalized, {
                    ...addr,
                    line1,
                    source: cleanSource,
                    sources: [cleanSource]
                });
            }
        }
        return Array.from(uniqueMap.values());
    }, [data.address.extractedAddresses]);

    const { register, handleSubmit, formState: { errors }, control, setValue, trigger, getValues, reset, watch } = useForm<AddressDetails>({
        resolver: yupResolver(addressDetailsSchema) as unknown as Resolver<AddressDetails>,
        defaultValues: data.address,
    });

    // sameAsPresent = "present address is the same as the permanent (Aadhaar) address".
    const sameAsPresent = useWatch({ control, name: 'sameAsPresent' });
    const presentAddress = useWatch({ control, name: 'present' });
    const permanentAddress = useWatch({ control, name: 'permanent' });
    const presentProof = useWatch({ control, name: 'presentProof' });
    const presentAttestation = useWatch({ control, name: 'presentAttestation' });

    // Field officer = the signed-in person filling the form (not the candidate in self-onboarding).
    const staffUser = useAuthStore((s) => s.user);
    const hasAadhaarAddress = useMemo(
        () => (data.address.extractedAddresses || []).some((a) => /aadhaar/i.test(a.source || '')),
        [data.address.extractedAddresses]
    );
    const permanentIsBengaluru = isBengaluruAddress(permanentAddress);
    const presentIsBengaluru = isBengaluruAddress(presentAddress);
    const presentKey = addressFingerprint(presentAddress);
    const needsPresentProof = !sameAsPresent;
    const attestationValid = !!presentAttestation && presentAttestation.addressKey === presentKey;
    // Present-address choices from documents: Bengaluru addresses only.
    const bengaluruExtracted = useMemo(() => uniqueAddresses.filter((a) => isBengaluruAddress(a)), [uniqueAddresses]);

    useEffect(() => {
        // Sync form with global store data, which might have been pre-filled
        const addressData = JSON.parse(JSON.stringify(data.address));
        let updated = false;
        if (!addressData.present.country) {
            addressData.present.country = 'India';
            updated = true;
        }
        if (!addressData.permanent.country) {
            addressData.permanent.country = 'India';
            updated = true;
        }
        if (updated) {
            updateAddress(addressData);
        }
    }, [data.address, updateAddress]);

    const loadedRecordIdRef = useRef<string | null>(null);

    useEffect(() => {
        const currentRecordId = data.id || 'new';
        if (loadedRecordIdRef.current !== currentRecordId) {
            loadedRecordIdRef.current = currentRecordId;
            reset(data.address);
        }
    }, [data.id, data.address, reset]);

    // Auto-fill newly extracted address fields from store if form fields are empty
    useEffect(() => {
        const currentVals = watch();
        let shouldSync = false;
        const updated = { ...currentVals };

        if (data.address?.present) {
            const addr = data.address.present;
            if (addr.line1 && (!currentVals.present?.line1 || currentVals.present.line1.trim() === '')) {
                updated.present = { ...updated.present, ...addr };
                if (updated.sameAsPresent) {
                    updated.permanent = { ...updated.permanent, ...addr };
                }
                shouldSync = true;
            }
            if (addr.pincode && (!currentVals.present?.pincode || currentVals.present.pincode.trim() === '')) {
                updated.present = { ...updated.present, pincode: addr.pincode };
                if (updated.sameAsPresent) {
                    updated.permanent = { ...updated.permanent, pincode: addr.pincode };
                }
                shouldSync = true;
            }
        }

        if (shouldSync) {
            reset(updated);
        }
    }, [data.address, reset, watch]);

    // This effect syncs the form state back to the Zustand store on change, with a debounce.
    useEffect(() => {
        let debounceTimer: number;
        const subscription = watch((value) => {
            clearTimeout(debounceTimer);
            debounceTimer = window.setTimeout(() => {
                updateAddress(value as AddressDetails);
            }, 500);
        });
        return () => {
            subscription.unsubscribe();
            clearTimeout(debounceTimer);
        };
    }, [watch, updateAddress]);

    // Present = permanent (Aadhaar) only while that address is in Bengaluru.
    useEffect(() => {
        if (!sameAsPresent || !permanentAddress) return;
        if (!isBengaluruAddress(permanentAddress)) {
            setValue('sameAsPresent', false);
            return;
        }
        if (addressFingerprint(permanentAddress) !== addressFingerprint(presentAddress)) {
            setValue('present', { ...permanentAddress });
            if (data.address.permanent.verifiedStatus) {
                setAddressVerifiedStatus('present', data.address.permanent.verifiedStatus);
            }
            trigger('present');
        }
    }, [sameAsPresent, permanentAddress, presentAddress, setValue, trigger, data.address.permanent.verifiedStatus, setAddressVerifiedStatus]);

    // A confirmation is for one exact address: editing the present address clears it.
    useEffect(() => {
        if (presentAttestation && presentAttestation.addressKey !== presentKey) {
            setValue('presentAttestation', null);
        }
    }, [presentAttestation, presentKey, setValue]);

    const toggleAttestation = (checked: boolean) => {
        if (!checked || !staffUser) { setValue('presentAttestation', null); return; }
        setValue('presentAttestation', {
            userId: staffUser.id,
            name: staffUser.name || 'Field Officer',
            role: String(staffUser.role || ''),
            at: new Date().toISOString(),
            addressKey: presentKey,
        });
    };
    
    const handleManualInput = (type: 'present' | 'permanent', field: keyof NonNullable<Address['verifiedStatus']>) => {
        setAddressVerifiedStatus(type, { [field]: false });
    };

    const handlePincodeBlur = async (e: React.FocusEvent<HTMLInputElement>) => {
        const pincode = e.target.value;
        handleManualInput('present', 'pincode');
        if (addressSettings.enablePincodeVerification && /^[1-9][0-9]{5}$/.test(pincode)) {
            setIsPincodeLoading(true);
            setPincodeError('');
            try {
                const details = await dataSource.getPincodeDetails(pincode);
                setValue('present.city', details.city, { shouldValidate: true });
                setValue('present.state', details.state, { shouldValidate: true });
                setAddressVerifiedStatus('present', { city: true, state: true, pincode: true });
            } catch (error) {
                setPincodeError('Invalid Pincode. Please check and try again.');
            } finally {
                setIsPincodeLoading(false);
            }
        }
    };

    const handlePermanentPincodeBlur = async (e: React.FocusEvent<HTMLInputElement>) => {
        const pincode = e.target.value;
        handleManualInput('permanent', 'pincode');
        if (addressSettings.enablePincodeVerification && /^[1-9][0-9]{5}$/.test(pincode)) {
            setIsPincodeLoading(true);
            setPincodeError('');
            try {
                const details = await dataSource.getPincodeDetails(pincode);
                setValue('permanent.city', details.city, { shouldValidate: true });
                setValue('permanent.state', details.state, { shouldValidate: true });
                setAddressVerifiedStatus('permanent', { city: true, state: true, pincode: true });

                // ── ISMW: compare permanent state (already resolved) vs current GPS state ──
                // Skipped for candidate self-onboarding: the candidate's device location is not the
                // worksite, so migrant detection is done by HR during review instead.
                if (isCandidate) return;
                setIsmwLoading(true);
                try {
                    // Pass state from India Post response as override to avoid double-calling the API
                    const flags = await detectMigrantStatus(pincode, details.state);
                    setIsmwFlags(flags);
                    setIsmwLocalAddress(null); // reset local address capture if pincode changes
                    // Persist ISMW flags to onboarding store so gateway can read them on approval
                    updateAddress({ ...getValues(), ismwFlags: flags } as any);
                } catch {
                    // ISMW detection failure is non-blocking
                } finally {
                    setIsmwLoading(false);
                }
            } catch (error) {
                setPincodeError('Invalid Pincode. Please check and try again.');
            } finally {
                setIsPincodeLoading(false);
            }
        }
    };

    const onSubmit: SubmitHandler<AddressDetails> = async (formData) => {
        const fail = (message: string) => { setToast?.({ message, type: 'error' }); };
        if (!isBengaluruAddress(formData.present)) {
            return fail('Present address must be in Bengaluru. Enter your current Bengaluru address.');
        }
        if (!formData.sameAsPresent) {
            if (!formData.presentProof?.type) return fail('Select the type of present address proof.');
            if (!formData.presentProof?.file) return fail('Upload one proof for the present address.');
            if (!isCandidate) {
                const att = formData.presentAttestation;
                if (!att || att.addressKey !== addressFingerprint(formData.present)) {
                    return fail('Field officer must confirm the present address and proof before continuing.');
                }
            }
        } else {
            // Same as Aadhaar: no separate proof or confirmation needed.
            formData = { ...formData, presentProof: null, presentAttestation: null };
        }
        updateAddress(formData);
        await onValidated();
    };

    const onInvalid = (errors: any) => {
        console.error("AddressDetails Validation Errors:", errors);
        const firstErr = Object.values(errors)[0] as any;
        if (firstErr?.message && setToast) {
            setToast({ message: `Please fix: ${firstErr.message}`, type: 'error' });
        }
    };

    return (
        <form onSubmit={handleSubmit(onSubmit, onInvalid)} id="address-form">
            <FormHeader title="Address Details" subtitle="Your communication and permanent address." />
            <CorrectionsBanner step="address" />

            <div className="space-y-8">
                {/* ── Permanent address: as per Aadhaar ── */}
                <div>
                    <div className="flex items-center gap-2 mb-1">
                        <h4 className="text-md font-semibold text-primary-text">Permanent Address</h4>
                        {hasAadhaarAddress && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 bg-emerald-500/10 border border-emerald-500/20 rounded-full px-2 py-0.5">
                                <BadgeCheck className="h-3.5 w-3.5" /> From Aadhaar
                            </span>
                        )}
                    </div>
                    <p className="text-xs text-muted mb-4">
                        {hasAadhaarAddress
                            ? 'Filled from the uploaded Aadhaar. Correct it only if the scan misread something.'
                            : 'Upload Aadhaar to fill this automatically, or enter the address exactly as on Aadhaar.'}
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                        <div className="sm:col-span-2">
                            <VerifiedInput label="Address Line 1" id="permanent.line1"
                                isVerified={!!data.address.permanent.verifiedStatus?.line1}
                                hasValue={!!permanentAddress?.line1}
                                onManualInput={() => handleManualInput('permanent', 'line1')}
                                error={errors.permanent?.line1?.message} registration={register('permanent.line1')} />
                        </div>
                        <div className="sm:col-span-2"><Input label="Address Line 2 (Optional)" id="permanent.line2" registration={register('permanent.line2')} /></div>
                        <VerifiedInput label="Country" id="permanent.country"
                            isVerified={!!data.address.permanent.verifiedStatus?.country}
                            hasValue={!!permanentAddress?.country}
                            onManualInput={() => handleManualInput('permanent', 'country')}
                            error={errors.permanent?.country?.message} registration={register('permanent.country')}
                        />
                        <div className="relative">
                            <VerifiedInput label="Pincode" id="permanent.pincode" type="tel"
                                isVerified={!!data.address.permanent.verifiedStatus?.pincode}
                                hasValue={!!permanentAddress?.pincode}
                                onManualInput={() => handleManualInput('permanent', 'pincode')}
                                error={errors.permanent?.pincode?.message} registration={register('permanent.pincode')}
                                onBlur={handlePermanentPincodeBlur} />
                            {(isPincodeLoading || ismwLoading) && <Loader2 className="absolute right-3 top-9 h-5 w-5 animate-spin text-muted" />}
                        </div>
                        <VerifiedInput label="City" id="permanent.city"
                            isVerified={!!data.address.permanent.verifiedStatus?.city}
                            hasValue={!!permanentAddress?.city}
                            onManualInput={() => handleManualInput('permanent', 'city')}
                            error={errors.permanent?.city?.message} registration={register('permanent.city')} />
                        <VerifiedInput label="State" id="permanent.state"
                            isVerified={!!data.address.permanent.verifiedStatus?.state}
                            hasValue={!!permanentAddress?.state}
                            onManualInput={() => handleManualInput('permanent', 'state')}
                            error={errors.permanent?.state?.message} registration={register('permanent.state')} />

                            {/* ── ISMW Compliance Alert ── */}
                            {ismwFlags && (
                                <div className={`sm:col-span-2 rounded-lg p-4 border flex flex-col gap-2 ${
                                    ismwFlags.isMigrant
                                        ? 'bg-amber-900/20 border-amber-500/40'
                                        : 'bg-green-900/20 border-green-500/30'
                                }`}>
                                    <div className="flex items-center gap-2 font-semibold text-sm">
                                        {ismwFlags.isMigrant ? (
                                            <><ShieldAlert className="h-4 w-4 text-amber-400 flex-shrink-0" />
                                            <span className="text-amber-300">Inter-State Migrant Worker Detected</span></>
                                        ) : (
                                            <><MapPin className="h-4 w-4 text-green-400 flex-shrink-0" />
                                            <span className="text-green-300">Local Worker — No ISMW compliance required</span></>
                                        )}
                                    </div>
                                    <p className="text-xs text-muted">{ismwFlags.ismwComplianceNote}</p>
                                    {ismwFlags.isMigrant && (
                                        <div className="grid grid-cols-2 gap-1 mt-1">
                                            {ismwFlags.requiresLocalAddress && (
                                                <div className="flex items-center gap-1.5 text-xs text-amber-400">
                                                    <AlertTriangle className="h-3 w-3 flex-shrink-0" />
                                                    Local address capture required
                                                </div>
                                            )}
                                            {ismwFlags.requiresPhysicalPCC && (
                                                <div className="flex items-center gap-1.5 text-xs text-amber-400">
                                                    <AlertTriangle className="h-3 w-3 flex-shrink-0" />
                                                    Physical PCC at deployment city
                                                </div>
                                            )}
                                            {ismwFlags.requiresBonafideCertificate && (
                                                <div className="flex items-center gap-1.5 text-xs text-amber-400">
                                                    <AlertTriangle className="h-3 w-3 flex-shrink-0" />
                                                    Bonafide certificate required
                                                </div>
                                            )}
                                            {ismwFlags.requiresGeoTaggedPhoto && (
                                                <div className="flex items-center gap-1.5 text-xs text-amber-400">
                                                    <AlertTriangle className="h-3 w-3 flex-shrink-0" />
                                                    Geo-tagged photo at local address
                                                </div>
                                            )}
                                        </div>
                                    )}
                                </div>
                            )}

                            {/* ── ISMW Local Address Capture sub-step ── */}
                            {ismwFlags?.isMigrant && !ismwLocalAddress && (
                                <div className="sm:col-span-2">
                                    <ISMWLocalAddressCapture
                                        deploymentState={presentAddress?.state ?? ''}
                                        requiresEmergencyContact={!!ismwFlags.requiresBonafideCertificate}
                                        onComplete={(localAddr) => {
                                            setIsmwLocalAddress(localAddr);
                                            updateAddress({ ...getValues(), ismwLocalAddress: localAddr } as any);
                                        }}
                                    />
                                </div>
                            )}
                            {ismwLocalAddress && (
                                <div className="sm:col-span-2 flex items-center gap-2 text-sm text-green-500 font-medium">
                                    <CheckCircle2 className="h-4 w-4" />
                                    Local ISMW address captured — {ismwLocalAddress.city}, {ismwLocalAddress.pincode}
                                </div>
                            )}
                    </div>
                </div>

                {/* ── Present address: must be in Bengaluru ── */}
                <div>
                    <h4 className="text-md font-semibold text-primary-text mb-1">Present Address (Bengaluru)</h4>
                    <p className="text-xs text-muted mb-4">Where the employee lives now. It must be a Bengaluru address.</p>

                    <div className="flex items-start mb-4">
                        <input id="sameAsPresent" type="checkbox" {...register('sameAsPresent')}
                            disabled={!permanentIsBengaluru}
                            className="mt-0.5 h-4 w-4 text-accent border-gray-300 rounded focus:ring-accent disabled:opacity-40" />
                        <label htmlFor="sameAsPresent" className={`ml-2 block text-sm ${permanentIsBengaluru ? 'text-muted' : 'text-muted/60'}`}>
                            Same as permanent (Aadhaar) address
                            {!permanentIsBengaluru && permanentAddress?.line1 && (
                                <span className="block text-xs text-amber-600 mt-0.5">
                                    The Aadhaar address is outside Bengaluru, so enter the current Bengaluru address and upload one proof.
                                </span>
                            )}
                        </label>
                    </div>

                    {sameAsPresent ? (
                        <div className="flex items-center gap-2 text-sm text-emerald-600 font-medium">
                            <CheckCircle2 className="h-4 w-4" /> Present address is the Bengaluru Aadhaar address above.
                        </div>
                    ) : (
                        <div className="space-y-6 animate-fade-in-down">
                            {bengaluruExtracted.length > 0 && (
                                <div className="bg-[#243524]/20 p-4 rounded-lg border border-emerald-950/20">
                                    <label htmlFor="address-select" className="block text-xs font-semibold text-emerald-400 mb-2">
                                        Use a Bengaluru address read from your documents:
                                    </label>
                                    <select
                                        id="address-select"
                                        onChange={(e) => {
                                            const idx = parseInt(e.target.value);
                                            if (isNaN(idx)) return;
                                            const addr = bengaluruExtracted[idx];
                                            setValue('present.line1', addr.line1, { shouldValidate: true });
                                            setValue('present.line2', addr.line2 || '', { shouldValidate: true });
                                            setValue('present.city', addr.city, { shouldValidate: true });
                                            setValue('present.state', addr.state, { shouldValidate: true });
                                            setValue('present.country', addr.country, { shouldValidate: true });
                                            setValue('present.pincode', addr.pincode, { shouldValidate: true });
                                            setAddressVerifiedStatus('present', { line1: true, city: true, state: true, pincode: true, country: true });
                                        }}
                                        className="w-full bg-[#1b271b] border border-emerald-900/40 rounded px-3 py-2 text-sm text-gray-200 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                                    >
                                        <option value="">-- Choose Address --</option>
                                        {bengaluruExtracted.map((addr, index) => {
                                            const formattedSources = Array.from(new Set(addr.sources.map(s => /aadhaar/i.test(s) ? 'Aadhaar' : s))).join(', ');
                                            return (
                                                <option key={index} value={index}>
                                                    [{formattedSources}] {addr.line1 ? `${addr.line1}, ` : ''}{addr.city}, {addr.state} - {addr.pincode}
                                                </option>
                                            );
                                        })}
                                    </select>
                                </div>
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                                <div className="sm:col-span-2">
                                    <VerifiedInput label="Address Line 1" id="present.line1"
                                        isVerified={!!data.address.present.verifiedStatus?.line1}
                                        hasValue={!!presentAddress?.line1}
                                        onManualInput={() => handleManualInput('present', 'line1')}
                                        error={errors.present?.line1?.message} registration={register('present.line1')} />
                                </div>
                                <div className="sm:col-span-2">
                                    <Input label="Address Line 2 (Optional)" id="present.line2" registration={register('present.line2')} />
                                </div>
                                <VerifiedInput label="Country" id="present.country"
                                    isVerified={!!data.address.present.verifiedStatus?.country}
                                    hasValue={!!presentAddress?.country}
                                    onManualInput={() => handleManualInput('present', 'country')}
                                    error={errors.present?.country?.message} registration={register('present.country')}
                                />
                                <div className="relative">
                                    <VerifiedInput label="Pincode" id="present.pincode" type="tel"
                                        isVerified={!!data.address.present.verifiedStatus?.pincode}
                                        hasValue={!!presentAddress?.pincode}
                                        error={errors.present?.pincode?.message || pincodeError} registration={register('present.pincode')} onBlur={handlePincodeBlur} />
                                    {isPincodeLoading && <Loader2 className="absolute right-3 top-9 h-5 w-5 animate-spin text-muted" />}
                                </div>
                                <VerifiedInput label="City" id="present.city"
                                    isVerified={!!data.address.present.verifiedStatus?.city}
                                    hasValue={!!presentAddress?.city}
                                    onManualInput={() => handleManualInput('present', 'city')}
                                    error={errors.present?.city?.message} registration={register('present.city')} />
                                <VerifiedInput label="State" id="present.state"
                                    isVerified={!!data.address.present.verifiedStatus?.state}
                                    hasValue={!!presentAddress?.state}
                                    onManualInput={() => handleManualInput('present', 'state')}
                                    error={errors.present?.state?.message} registration={register('present.state')} />
                                {presentAddress?.pincode && !presentIsBengaluru && (
                                    <p className="sm:col-span-2 text-xs text-rose-600 flex items-center gap-1.5">
                                        <AlertTriangle className="h-3.5 w-3.5" /> This is not a Bengaluru address (Bengaluru pincodes start with 560 or 562).
                                    </p>
                                )}
                            </div>

                            {/* ── One proof for the present address ── */}
                            {needsPresentProof && (
                                <div className="rounded-lg border border-border p-4 space-y-4">
                                    <div className="flex items-center gap-2">
                                        <FileCheck2 className="h-4 w-4 text-emerald-600" />
                                        <span className="text-sm font-semibold text-primary-text">Present address proof (any one)</span>
                                    </div>
                                    <Controller name="presentProof" control={control} render={({ field }) => (
                                        <div className="space-y-4">
                                            <label className="block text-sm text-muted">
                                                Proof type
                                                <select
                                                    value={field.value?.type || ''}
                                                    onChange={(e) => field.onChange({ type: e.target.value, file: field.value?.file ?? null })}
                                                    className="mt-1 w-full rounded-lg border border-border bg-page px-3 py-2 text-sm text-primary-text"
                                                >
                                                    <option value="">Select proof type</option>
                                                    {PRESENT_ADDRESS_PROOF_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
                                                </select>
                                            </label>
                                            <UploadDocument
                                                label="Upload proof"
                                                file={field.value?.file ?? null}
                                                onFileChange={(file) => field.onChange({ type: field.value?.type || '', file })}
                                                allowCapture
                                                setToast={setToast}
                                            />
                                        </div>
                                    )} />
                                </div>
                            )}

                            {/* ── Field officer confirmation ── */}
                            {needsPresentProof && (isCandidate ? (
                                <p className="text-xs text-muted flex items-start gap-1.5">
                                    <ShieldAlert className="h-3.5 w-3.5 mt-0.5 flex-shrink-0 text-amber-500" />
                                    Your field officer will check this proof and confirm the present address before the onboarding goes forward.
                                </p>
                            ) : (
                                <label className={`flex items-start gap-3 rounded-lg border p-4 cursor-pointer ${attestationValid ? 'border-emerald-500/50 bg-emerald-500/5' : 'border-amber-500/40 bg-amber-500/5'}`}>
                                    <input type="checkbox" className="mt-0.5 h-4 w-4"
                                        checked={attestationValid}
                                        disabled={!presentProof?.file || !presentProof?.type || !presentIsBengaluru}
                                        onChange={(e) => toggleAttestation(e.target.checked)} />
                                    <span className="text-sm text-primary-text">
                                        <span className="font-semibold">Field officer confirmation</span>
                                        <span className="block text-muted mt-0.5">
                                            I, {staffUser?.name || 'the field officer'}, have checked the proof and confirm this is the employee&apos;s
                                            present Bengaluru address. I take responsibility for this record.
                                        </span>
                                        {attestationValid && presentAttestation && (
                                            <span className="block text-xs text-emerald-600 mt-1">
                                                Confirmed by {presentAttestation.name} on {new Date(presentAttestation.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                                            </span>
                                        )}
                                        {(!presentProof?.file || !presentProof?.type) && (
                                            <span className="block text-xs text-amber-600 mt-1">Upload the proof first.</span>
                                        )}
                                    </span>
                                </label>
                            ))}
                        </div>
                    )}
                </div>
            </div>
        </form>
    );
};

export default AddressDetails;