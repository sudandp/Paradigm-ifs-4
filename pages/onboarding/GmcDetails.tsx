import React, { useMemo, useEffect, useState } from 'react';
// Fix: Use inline type import for SubmitHandler
import { useForm, type SubmitHandler, Controller, type Resolver } from 'react-hook-form';
import { yupResolver } from '@hookform/resolvers/yup';
import * as yup from 'yup';
import { useOnboardingStore } from '../../store/onboardingStore';
import { useOnboardingStepHost } from '../../contexts/OnboardingDataSourceContext';
import CorrectionsBanner from './CorrectionsBanner';
import type { GmcDetails, UploadedFile, FamilyMember } from '../../types';
import FormHeader from '../../components/onboarding/FormHeader';
import Select from '../../components/ui/Select';
import UploadDocument from '../../components/UploadDocument';
import Checkbox from '../../components/ui/Checkbox';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { ShieldCheck, Info } from 'lucide-react';

// Fix: Removed generic type argument from yup.object and other yup calls
const gmcDetailsSchema = yup.object({
    isOptedIn: yup.boolean().nullable().required('Please choose whether you want to avail Group Medical Cover.'),

    selectedSpouseId: yup.string().optional(),
    selectedChildIds: yup.array().of(yup.string().required()).optional(),

    gmcPolicyCopy: yup.mixed().when('isOptedIn', {
        is: false,
        then: schema => schema.required('Please upload GMC policy copy (PNG, JPG, PDF up to 5MB).'),
        otherwise: schema => schema.optional().nullable(),
    }),
    declarationAccepted: yup.boolean().when('isOptedIn', {
        is: false,
        then: schema => schema.oneOf([true], 'Please accept the declaration to proceed.'),
        otherwise: schema => schema.optional(),
    }),

    // Add all other optional fields from GmcDetails type to ensure schema matches data shape
    policyAmount: yup.string().optional().nullable(),
    nomineeName: yup.string().optional().nullable(),
    nomineeRelation: yup.string().optional().nullable(),
    wantsToAddDependents: yup.boolean().optional().nullable(),
    optOutReason: yup.string().optional().nullable(),
    alternateInsuranceProvider: yup.string().optional().nullable(),
    alternateInsuranceStartDate: yup.string().optional().nullable(),
    alternateInsuranceEndDate: yup.string().optional().nullable(),
    alternateInsuranceCoverage: yup.string().optional().nullable(),
}).defined();


const GmcDetails = () => {
    const { onValidated } = useOnboardingStepHost();
    const { data: onboardingData, updateGmc } = useOnboardingStore();
    const isMobile = useMediaQuery('(max-width: 767px)');

    const { control, handleSubmit, formState: { errors }, watch, reset, setValue, getValues } = useForm<GmcDetails>({
        // FIX: Cast resolver to resolve type incompatibility between yup and react-hook-form.
        resolver: yupResolver(gmcDetailsSchema) as unknown as Resolver<GmcDetails>,
        defaultValues: onboardingData.gmc,
    });

    const isOptedIn = watch('isOptedIn');
    const selectedSpouseId = watch('selectedSpouseId');
    const selectedChildIds = watch('selectedChildIds') || [];

    const spouse = useMemo(() => onboardingData.family.find(m => m.relation === 'Spouse'), [onboardingData.family]);
    const children = useMemo(() => onboardingData.family.filter(m => m.relation === 'Child'), [onboardingData.family]);

    const isMarried = onboardingData.personal.maritalStatus === 'Married';
    const hasSpouseInFamily = !!spouse;

    const dependents = useMemo(() => {
        const all = [];
        if (spouse) all.push(spouse);
        all.push(...children);
        return all;
    }, [spouse, children]);

    const salary = onboardingData.personal.salary;
    const isSalaryAboveThreshold = salary != null && (salary > 20000 || salary > 21000);

    // Auto default to true if salary is above 20,000 threshold and not yet selected
    useEffect(() => {
        if (isSalaryAboveThreshold && onboardingData.gmc.isOptedIn === null) {
            setValue('isOptedIn', true, { shouldDirty: true });
            updateGmc({ isOptedIn: true });
        }
    }, [isSalaryAboveThreshold, onboardingData.gmc.isOptedIn, setValue, updateGmc]);
    
    // This effect pre-selects all dependents if GMC is opted in and no selections have been made.
    useEffect(() => {
        if (onboardingData.gmc.isOptedIn === true) {
            const noDependentsSelected = !onboardingData.gmc.selectedSpouseId && (!onboardingData.gmc.selectedChildIds || onboardingData.gmc.selectedChildIds.length === 0);
            const dependentsAvailable = spouse || children.length > 0;

            if (noDependentsSelected && dependentsAvailable) {
                setValue('selectedSpouseId', spouse?.id || '', { shouldDirty: true });
                setValue('selectedChildIds', children.map(c => c.id), { shouldDirty: true });
            }
        }
    }, [onboardingData.gmc.isOptedIn, spouse, children, setValue, onboardingData.gmc.selectedSpouseId, onboardingData.gmc.selectedChildIds]);


    useEffect(() => {
        reset(onboardingData.gmc);
    }, [onboardingData.gmc, reset]);

    // This effect syncs the form state back to the Zustand store on change, with a debounce.
    useEffect(() => {
        let debounceTimer: number;
        const subscription = watch((value) => {
            clearTimeout(debounceTimer);
            debounceTimer = window.setTimeout(() => {
                updateGmc(value as GmcDetails);
            }, 500);
        });
        return () => {
            subscription.unsubscribe();
            clearTimeout(debounceTimer);
        };
    }, [watch, updateGmc]);

    const onSubmit: SubmitHandler<GmcDetails> = async (formData) => {
        // Clear data from the other branch before saving
        const finalData = { ...formData };
        if (formData.isOptedIn) {
            finalData.gmcPolicyCopy = null;
            finalData.declarationAccepted = false;
        } else {
            finalData.selectedSpouseId = '';
            finalData.selectedChildIds = [];
        }
        updateGmc(finalData);
        await onValidated();
    };
    
    const handleDependentChange = (dependent: FamilyMember, isChecked: boolean) => {
        if (dependent.relation === 'Spouse') {
            setValue('selectedSpouseId', isChecked ? dependent.id : '', { shouldDirty: true });
        } else { // Child
            const currentChildIds = getValues('selectedChildIds') || [];
            const newChildIds = isChecked
                ? [...currentChildIds, dependent.id]
                : currentChildIds.filter(id => id !== dependent.id);
            setValue('selectedChildIds', newChildIds, { shouldDirty: true });
        }
    };
    
    if (isMobile) {
        return (
             <form onSubmit={handleSubmit(onSubmit)} id="gmc-form">
                 <CorrectionsBanner step="gmc" />
                <p className="text-sm text-gray-500 mb-6">Please choose whether to enroll in the company's insurance plan.</p>
                <div className="space-y-4">
                    {isSalaryAboveThreshold && (
                        <div className="p-3 bg-emerald-900/40 border border-emerald-500/50 rounded-lg text-emerald-300 text-xs flex items-start gap-2">
                            <ShieldCheck className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                            <div>
                                <span className="font-bold block">GMC is Mandatory (Salary: ₹{salary?.toLocaleString()} &gt; ₹20,000)</span>
                                <span>Statutory ESI does not apply. Group Medical Cover is mandatory for this salary tier. Opting out requires uploading active alternate policy.</span>
                            </div>
                        </div>
                    )}
                    <p className="text-md font-semibold">Would you like to Avail Group Medical Cover?</p>
                    <Controller
                        name="isOptedIn"
                        control={control}
                        render={({ field }) => (
                            <div className="flex flex-col sm:flex-row gap-4">
                                <label className={`flex items-center p-4 rounded-lg border-2 cursor-pointer flex-1 ${field.value === true ? 'border-[#32cd32] bg-[#243524]' : 'border-[#374151]'}`}>
                                    <input type="radio" name={field.name} onBlur={field.onBlur} ref={field.ref} onChange={() => field.onChange(true)} checked={field.value === true} className="h-4 w-4 text-accent focus:ring-accent bg-transparent border-muted"/>
                                    <span className="ml-3 text-sm font-medium">Yes</span>
                                </label>
                                <label className={`flex items-center p-4 rounded-lg border-2 cursor-pointer flex-1 ${field.value === false ? 'border-[#32cd32] bg-[#243524]' : 'border-[#374151]'}`}>
                                    <input type="radio" name={field.name} onBlur={field.onBlur} ref={field.ref} onChange={() => field.onChange(false)} checked={field.value === false} className="h-4 w-4 text-accent focus:ring-accent bg-transparent border-muted"/>
                                    <span className="ml-3 text-sm font-medium">No</span>
                                </label>
                            </div>
                        )}
                    />

                    {isMarried && isOptedIn === null && (
                        <p className="mt-2 text-xs text-emerald-400 bg-emerald-500/10 p-3 rounded-lg border border-emerald-500/20 animate-pulse">
                            💡 Since you are Married, we recommend opting in to cover your spouse under the group medical cover.
                        </p>
                    )}
                    {isMarried && !hasSpouseInFamily && isOptedIn === true && (
                        <p className="mt-2 text-xs text-yellow-400 bg-yellow-500/10 p-3 rounded-lg border border-yellow-500/20">
                            ⚠️ You are marked as Married, but have not listed a Spouse in the Family Details section. Add them if you want to include them in the policy.
                        </p>
                    )}

                    {isOptedIn === true && (
                        <div className="pt-4 space-y-4 animate-fade-in-down">
                            <label className="text-sm font-medium text-gray-500">Select Dependents</label>
                            {dependents.map(dep => {
                                const isChecked = dep.relation === 'Spouse' ? selectedSpouseId === dep.id : selectedChildIds.includes(dep.id);
                                return (
                                    <Checkbox
                                        key={dep.id}
                                        id={`dep-mob-${dep.id}`}
                                        label={`${dep.name} (${dep.relation})`}
                                        checked={isChecked}
                                        onChange={(e) => handleDependentChange(dep, e.target.checked)}
                                    />
                                );
                            })}
                        </div>
                    )}
                    {isOptedIn === false && (
                         <div className="pt-4 space-y-4 animate-fade-in-down">
                            <Controller name="gmcPolicyCopy" control={control} render={({ field, fieldState }) => (
                                <UploadDocument label="Upload GMC Policy Copy" file={field.value} onFileChange={field.onChange} error={fieldState.error?.message} allowCapture/>
                            )} />
                            <Controller name="declarationAccepted" control={control} render={({ field, fieldState }) => (
                                 <label className="flex items-center gap-3 p-4 bg-[#243524] rounded-lg border border-[#374151]">
                                    <input type="checkbox" checked={field.value ?? false} onChange={field.onChange} className="h-5 w-5 rounded text-accent focus:ring-accent bg-transparent border-[#9ca89c]" />
                                    <span>I declare I will not avail company GMC and the uploaded policy is valid.</span>
                                </label>
                            )} />
                         </div>
                    )}
                </div>
            </form>
        );
    }

    return (
        <form onSubmit={handleSubmit(onSubmit)} id="gmc-form">
            <FormHeader title="Group Medical Cover (GMC)" subtitle="Please choose whether to enroll in the company's insurance plan." />
            <CorrectionsBanner step="gmc" />

            <div className="space-y-6">
                {isSalaryAboveThreshold && (
                    <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-xl text-emerald-800 dark:text-emerald-300 flex items-start gap-3">
                        <ShieldCheck className="h-5 w-5 text-emerald-600 dark:text-emerald-400 flex-shrink-0 mt-0.5" />
                        <div>
                            <div className="flex items-center gap-2">
                                <span className="text-sm font-bold text-emerald-950 dark:text-emerald-200">
                                    Group Medical Cover (GMC) is Mandatory
                                </span>
                                <span className="text-[11px] font-extrabold uppercase px-2.5 py-0.5 rounded-full bg-emerald-600 text-white tracking-wider">
                                    Policy Mandatory
                                </span>
                            </div>
                            <p className="text-xs text-muted mt-1">
                                Because employee's salary (₹{salary?.toLocaleString()}) exceeds ₹20,000, statutory ESI does not apply and Group Medical Cover (GMC) is mandatory. If opting out, you must upload a valid copy of active alternate medical insurance policy.
                            </p>
                        </div>
                    </div>
                )}

                <div>
                    <label className="text-md font-semibold text-primary-text mb-2 block">Would you like to Avail Group Medical Cover?</label>
                    <Controller
                        name="isOptedIn"
                        control={control}
                        render={({ field }) => (
                            <div className="flex flex-col sm:flex-row gap-4">
                                <label className={`flex items-center p-4 rounded-lg border-2 cursor-pointer flex-1 ${field.value === true ? 'border-accent bg-accent-light' : 'border-border'}`}>
                                    <input type="radio" name={field.name} onBlur={field.onBlur} ref={field.ref} onChange={() => field.onChange(true)} checked={field.value === true} className="h-4 w-4 text-accent focus:ring-accent" />
                                    <span className="ml-3 text-sm font-medium">Yes</span>
                                </label>
                                <label className={`flex items-center p-4 rounded-lg border-2 cursor-pointer flex-1 ${field.value === false ? 'border-accent bg-accent-light' : 'border-border'}`}>
                                    <input type="radio" name={field.name} onBlur={field.onBlur} ref={field.ref} onChange={() => field.onChange(false)} checked={field.value === false} className="h-4 w-4 text-accent focus:ring-accent" />
                                    <span className="ml-3 text-sm font-medium">No</span>
                                </label>
                            </div>
                        )}
                    />
                    {errors.isOptedIn && <p className="mt-1 text-xs text-red-600">{errors.isOptedIn.message}</p>}
                    {isMarried && isOptedIn === null && (
                        <p className="mt-2 text-xs text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 p-3 rounded-lg border border-emerald-500/20 animate-pulse">
                            💡 Since you are Married, we recommend opting in to cover your spouse under the group medical cover.
                        </p>
                    )}
                    {isMarried && !hasSpouseInFamily && isOptedIn === true && (
                        <p className="mt-2 text-xs text-yellow-600 dark:text-yellow-400 bg-yellow-500/10 p-3 rounded-lg border border-yellow-500/20">
                            ⚠️ You are marked as Married, but have not listed a Spouse in the Family Details section. Add them if you want to include them in the policy.
                        </p>
                    )}
                </div>

                {isOptedIn === true && (
                    <div className="pt-4 border-t space-y-4 animate-fade-in-down">
                        <label className="text-md font-semibold text-primary-text mb-2 block">Select Dependents for Policy</label>
                        <p className="text-sm text-muted -mt-2 mb-2">Spouse and children are included by default. Uncheck any dependents you do not want to include.</p>

                        <div className="space-y-2 p-4 border rounded-lg bg-page">
                            {dependents.length > 0 ? (
                                dependents.map(dep => {
                                    const isChecked = dep.relation === 'Spouse'
                                        ? selectedSpouseId === dep.id
                                        : selectedChildIds.includes(dep.id);
                                    
                                    return (
                                        <Checkbox
                                            key={dep.id}
                                            id={`dep-${dep.id}`}
                                            label={`${dep.name} (${dep.relation})`}
                                            checked={isChecked}
                                            onChange={(e) => handleDependentChange(dep, e.target.checked)}
                                        />
                                    );
                                })
                            ) : (
                                <p className="text-sm text-muted">No spouse or children added. Please add them in the "Family Details" section to include them in the policy.</p>
                            )}
                        </div>
                    </div>
                )}

                {isOptedIn === false && (
                    <div className="pt-4 border-t space-y-4 animate-fade-in-down">
                       <Controller
                            name="gmcPolicyCopy"
                            control={control}
                            render={({ field, fieldState }) => (
                                <UploadDocument
                                    label="Upload GMC Policy Copy"
                                    file={field.value}
                                    onFileChange={field.onChange}
                                    allowedTypes={['image/png', 'image/jpeg', 'application/pdf']}
                                    error={fieldState.error?.message}
                                />
                            )}
                       />

                       <Controller
                            name="declarationAccepted"
                            control={control}
                            render={({ field, fieldState }) => (
                                <div className="space-y-1">
                                    <Checkbox
                                        id="declarationAccepted"
                                        label="I declare that I will not avail company GMC and the uploaded policy is valid."
                                        checked={field.value ?? false}
                                        onChange={field.onChange}
                                    />
                                    {fieldState.error && <p className="text-xs text-red-600">{fieldState.error.message}</p>}
                                </div>
                            )}
                       />
                    </div>
                )}
            </div>
        </form>
    );
};

export default GmcDetails;
