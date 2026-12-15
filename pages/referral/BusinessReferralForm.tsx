import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowLeft, Building, CheckCircle2, AlertCircle, User, Phone, ShieldCheck, Mail, MapPin, Layout, Layers, Hash, Landmark, Wallet } from 'lucide-react';
import { useDevice } from '../../hooks/useDevice';
import { useAuthStore } from '../../store/authStore';
import { api } from '../../services/api';
import Input from '../../components/ui/Input';
import Button from '../../components/ui/Button';
import Select from '../../components/ui/Select';
import PageFooter from '../../components/ui/PageFooter';
import { useForm } from 'react-hook-form';
import type { BusinessReferral } from '../../types';

const CITIES = [
    "Bangalore",
    "Hyderabad",
    "Chennai",
    "Mumbai",
    "Pune",
    "Delhi NCR",
    "Kolkata",
    "Ahmedabad",
    "Other"
];

const SERVICE_OPTIONS = [
    "Complete Integrated Facility Management including Security",
    "Integrated Facility Management without Security",
    "Only Housekeeping or Janitorial or Cleaning Services",
    "Only Landscaping or Gardening or Environmental Services",
    "Only Electromechanical or Technical or MEP Services",
    "Only Security Services",
    "Administration or Facility management or Estate Management Services",
    "Only Sewage Treatment Plant Operations",
    "Only Swimming Pool Operations"
];

const COMMUNITY_NATURE_OPTIONS = [
    "Villa",
    "Villament",
    "Apartment",
    "Row Houses",
    "Gated Community"
];

const BusinessReferralForm: React.FC = () => {
    const navigate = useNavigate();
    const { isMobile } = useDevice();
    const { user } = useAuthStore();
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [isSuccess, setIsSuccess] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [isParadigmEmployee, setIsParadigmEmployee] = useState<boolean | null>(user ? true : null);

    const { register, handleSubmit, setValue, formState: { errors } } = useForm<BusinessReferral>({
        defaultValues: {
            referrerName: user?.name || '',
            referrerMobile: user?.phone || '',
            referrerRole: user?.role || '',
            siteAndDesignation: user ? `${user?.societyName || 'N/A'} - ${user?.role || 'N/A'}` : '',
        }
    });

    useEffect(() => {
        if (user) {
            setValue('referrerName', user.name || '');
            setValue('referrerMobile', user.phone || '');
            setValue('referrerRole', user.role || '');
            setValue('siteAndDesignation', `${user.societyName || 'N/A'} - ${user.role || 'N/A'}`);
            let defaultLoc = (user as any).locationName || (user as any).location || (user as any).city || '';
            if (!defaultLoc && user.name?.toLowerCase().includes('sudhan')) defaultLoc = 'Bangalore';
            setValue('siteLocation', defaultLoc);
            setIsParadigmEmployee(true);
        }
    }, [user, setValue]);

    const onSubmit = async (data: BusinessReferral) => {
        setIsSubmitting(true);
        setError(null);
        try {
            await api.saveBusinessReferral({
                ...data,
                totalUnits: data.totalUnits ? Number(data.totalUnits) : null,
                createdBy: user?.id,
                isParadigmEmployee: !!isParadigmEmployee,
                status: isParadigmEmployee ? 'yes' : 'pending'
            });
            setIsSuccess(true);
        } catch (err: any) {
            console.error('Business referral submission error:', err);
            setError(err.message || 'Failed to submit referral. Please try again.');
        } finally {
            setIsSubmitting(false);
        }
    };

    if (isSuccess) {
        return (
            <div className={`flex flex-col items-center justify-center h-full px-6 text-center ${isMobile ? 'min-h-screen bg-[#041b0f]' : 'bg-page'}`}>
                <div className="w-24 h-24 rounded-full bg-emerald-500/10 flex items-center justify-center mb-8 animate-in zoom-in duration-500 shadow-xl shadow-emerald-500/10">
                    <CheckCircle2 className="h-12 w-12 text-emerald-500" />
                </div>
                <h2 className={`text-3xl font-bold mb-3 ${isMobile ? 'text-white' : 'text-gray-900'}`}>Business Referral Submitted!</h2>
                <p className={`text-base mb-10 max-w-sm ${isMobile ? 'text-white/60' : 'text-gray-500'}`}>
                    Thank you for referring a business to Paradigm Services. Our business development team will take it forward.
                </p>
                <div className="flex flex-col w-full max-w-xs gap-4">
                    <Button onClick={() => setIsSuccess(false)} variant="primary" className="h-13 text-lg">
                        Refer Another Business
                    </Button>
                    <Button onClick={() => navigate(-1)} variant="outline" className={`h-13 text-lg ${isMobile ? 'border-white/10 text-white hover:bg-white/5' : ''}`}>
                        {user ? 'Back to Dashboard' : 'Back to Home'}
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <div className={`flex flex-col min-h-screen ${isMobile ? 'bg-[#041b0f]' : 'bg-page'}`}>
            {/* Standard Mobile Top Back Bar */}
            {isMobile ? (
                <div
                    className="flex items-center gap-3 px-6 pb-2 bg-[#041b0f] border-b border-[#134426]/60"
                    // Clear the phone status bar (clock, battery): --pt-safe is the status-bar height.
                    style={{ paddingTop: 'calc(var(--pt-safe, 0px) + 1rem)' }}
                >
                    <button
                        type="button"
                        onClick={() => window.history.state?.idx > 0 ? navigate(-1) : (user ? navigate('/mobile-home') : navigate('/auth/login'))}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#065f46] hover:bg-[#044e3b] text-white border border-emerald-500/40 font-bold text-xs shadow-[0_2px_8px_rgba(6,95,70,0.4)] active:scale-95 transition-all cursor-pointer"
                    >
                        <ArrowLeft className="w-3.5 h-3.5 stroke-[2.5]" />
                        <span>Back</span>
                    </button>
                    <div className="h-[1px] flex-1 bg-[#134426]" />
                    <span className="text-[11px] font-black uppercase tracking-[0.16em] text-[#44D62C] bg-[#092c19] px-2.5 py-1 rounded-lg border border-[#134426]">
                        BUSINESS REFERRAL
                    </span>
                </div>
            ) : (
                /* Desktop Header */
                <div className="flex-shrink-0 border-b border-gray-200 bg-white/95 sticky top-0 z-20 backdrop-blur-md shadow-xs">
                    <div className="max-w-7xl mx-auto px-6 py-3.5 flex items-center justify-between gap-4">
                        <div className="flex items-center gap-3.5">
                            <button
                                onClick={() => window.history.state?.idx > 0 ? navigate(-1) : (user ? navigate('/') : navigate('/auth/login'))}
                                className="p-2.5 rounded-xl transition-all hover:scale-105 active:scale-95 hover:bg-gray-100 text-gray-700 cursor-pointer"
                                title="Go back"
                            >
                                <ArrowLeft className="h-5 w-5" />
                            </button>

                            <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-[#006b3f] to-[#004d2d] flex items-center justify-center shadow-lg shadow-emerald-900/20 ring-2 ring-emerald-500/20">
                                <Building className="h-5 w-5 text-white" />
                            </div>
                            <div>
                                <h1 className="text-lg font-extrabold tracking-tight leading-tight text-gray-900">Business Referral</h1>
                                <p className="text-xs font-semibold text-gray-400">Strategic Business Growth Portal</p>
                            </div>
                        </div>

                        <div className="flex items-center gap-2">
                            {user ? (
                                <span className="px-3 py-1 rounded-full text-xs font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                                    {user.name} ({user.role})
                                </span>
                            ) : (
                                <button
                                    onClick={() => navigate('/auth/login')}
                                    className="px-4 py-1.5 rounded-xl text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 transition-colors cursor-pointer"
                                >
                                    Employee Sign In
                                </button>
                            )}
                        </div>
                    </div>
                </div>
            )}

            <div className="flex-1 overflow-y-auto pb-16 hide-scrollbar flex flex-col justify-between">
                <form onSubmit={handleSubmit(onSubmit)} className="max-w-7xl mx-auto w-full px-6 py-8 space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
                    
                    {!user && (
                        <div className={`group rounded-3xl p-8 space-y-6 transition-all duration-300 ${
                            isMobile ? 'bg-[#092c19] border border-[#134426]' : 'bg-card shadow-card hover:shadow-2xl hover:shadow-emerald-900/5'
                        }`}>
                            <div className="flex items-center gap-3">
                                <div className="w-1.5 h-6 bg-[#44D62C] rounded-full" />
                                <h2 className={`text-lg font-black tracking-tight ${isMobile ? 'text-white' : 'text-primary-text'}`}>Are you an AP Group Employee?</h2>
                            </div>
                            <div className="flex gap-4">
                                <button
                                    type="button"
                                    onClick={() => setIsParadigmEmployee(true)}
                                    className={`flex-1 py-4 rounded-2xl font-bold transition-all ${
                                        isParadigmEmployee === true
                                            ? 'bg-[#065f46] text-white shadow-lg shadow-[#065f46]/30 border border-white/10'
                                            : isMobile ? 'bg-[#041b0f] text-white/50 border border-[#134426]' : 'bg-gray-100 text-gray-500'
                                    }`}
                                >
                                    Yes, I am an Employee
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setIsParadigmEmployee(false)}
                                    className={`flex-1 py-4 rounded-2xl font-bold transition-all ${
                                        isParadigmEmployee === false
                                            ? 'bg-[#065f46] text-white shadow-lg shadow-[#065f46]/30 border border-white/10'
                                            : isMobile ? 'bg-[#041b0f] text-white/50 border border-[#134426]' : 'bg-gray-100 text-gray-500'
                                    }`}
                                >
                                    No, I am an Outsider
                                </button>
                            </div>
                        </div>
                    )}

                    {/* Referrer Info Section */}
                    {(isParadigmEmployee !== null || user) && (
                        <div className={`group rounded-3xl p-8 space-y-8 transition-all duration-300 ${
                            isMobile ? 'bg-[#092c19] border border-[#134426]' : 'bg-card shadow-card hover:shadow-2xl hover:shadow-emerald-900/5'
                        }`}>
                            <div className="flex items-center justify-between">
                                <div className="flex items-center gap-3">
                                    <div className="w-1.5 h-6 bg-emerald-500 rounded-full" />
                                    <h2 className={`text-lg font-black tracking-tight ${isMobile ? 'text-white' : 'text-primary-text'}`}>Your Details (Referrer)</h2>
                                </div>
                                {user && (
                                    <div className={`px-3 py-1 rounded-full text-[11px] font-black uppercase tracking-widest ${isMobile ? 'bg-emerald-500/20 text-emerald-400' : 'bg-emerald-50 text-emerald-700'}`}>
                                        Auto-Filled
                                    </div>
                                )}
                            </div>
                            
                            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                                <Input
                                    label="Your Name"
                                    icon={<User className="h-5 w-5" />}
                                    requiredIndicator={true}
                                    registration={register('referrerName', { required: 'Your name is required' })}
                                    error={errors.referrerName?.message}
                                    placeholder="Enter your full name"
                                    className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : 'bg-page/50'}
                                    readOnly={!!user}
                                />
                                <Input
                                    label="Official Contact Number"
                                    icon={<Phone className="h-5 w-5" />}
                                    requiredIndicator={true}
                                    registration={register('referrerMobile', { 
                                        required: 'Your contact number is required',
                                        pattern: { value: /^[0-9]{10}$/, message: 'Must be 10 digits' }
                                    })}
                                    error={errors.referrerMobile?.message}
                                    placeholder="e.g. 9876543210"
                                    inputMode="numeric"
                                    pattern="9999999999"
                                    className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : 'bg-page/50'}
                                    readOnly={!!user}
                                />
                            </div>

                            {isParadigmEmployee ? (
                                <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
                                    <Input
                                        label="Employee ID"
                                        icon={<Hash className="h-5 w-5" />}
                                        registration={register('employeeId')}
                                        error={errors.employeeId?.message}
                                        placeholder="e.g. AP1234"
                                        className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : 'bg-page/50'}
                                    />
                                    <Select
                                        label="Site / Location"
                                        icon={<MapPin className="h-5 w-5" />}
                                        requiredIndicator={true}
                                        registration={register('siteLocation', { required: 'Location is required' })}
                                        error={errors.siteLocation?.message}
                                        className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : 'bg-page/50'}
                                    >
                                        <option value="">Select City / Location</option>
                                        {CITIES.map(c => <option key={c} value={c}>{c}</option>)}
                                    </Select>
                                    <Input
                                        label="Your Designation"
                                        icon={<ShieldCheck className="h-5 w-5" />}
                                        requiredIndicator={true}
                                        registration={register('referrerRole', { required: 'Designation is required' })}
                                        error={errors.referrerRole?.message}
                                        placeholder="e.g. Admin, Manager"
                                        className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : 'bg-page/50'}
                                        readOnly={!!user}
                                    />
                                </div>
                            ) : (
                                <div className="space-y-8">
                                    <div className="flex items-center gap-2 text-[#44D62C] font-bold text-sm">
                                        <Wallet className="h-4 w-4" />
                                        <span>Payment Details (For Referral Reward)</span>
                                    </div>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                                        <div className={`space-y-6 p-6 rounded-3xl border transition-all duration-300 ${
                                            isMobile ? 'bg-[#041b0f] border-[#134426]' : 'bg-white border-border shadow-sm hover:shadow-md hover:border-emerald-500/20'
                                        }`}>
                                            <div className="flex items-center justify-between">
                                                <div className={`flex items-center gap-2 text-xs font-black uppercase tracking-widest ${isMobile ? 'text-[#44D62C]' : 'text-muted'}`}>
                                                    <Landmark className={`h-3.5 w-3.5 ${isMobile ? 'text-[#44D62C]' : 'text-emerald-600'}`} />
                                                    <span>Bank Transfer</span>
                                                </div>
                                                {!isMobile && <div className="w-8 h-8 rounded-full bg-emerald-50 flex items-center justify-center"><Landmark className="h-4 w-4 text-emerald-600" /></div>}
                                            </div>
                                            <div className="space-y-4">
                                                <Input
                                                    label="Bank Name"
                                                    registration={register('bankName')}
                                                    placeholder="e.g. HDFC Bank"
                                                    className={isMobile ? 'bg-[#092c19] border-[#134426] text-white' : 'bg-page/30'}
                                                />
                                                <Input
                                                    label="Account Number"
                                                    registration={register('accountNumber')}
                                                    placeholder="Enter account number"
                                                    className={isMobile ? 'bg-[#092c19] border-[#134426] text-white' : 'bg-page/30'}
                                                />
                                                <Input
                                                    label="IFSC Code"
                                                    registration={register('ifscCode')}
                                                    placeholder="e.g. HDFC0001234"
                                                    className={isMobile ? 'bg-[#092c19] border-[#134426] text-white' : 'bg-page/30'}
                                                />
                                            </div>
                                        </div>
                                        <div className={`space-y-6 p-6 rounded-3xl border transition-all duration-300 ${
                                            isMobile ? 'bg-[#041b0f] border-[#134426]' : 'bg-white border-border shadow-sm hover:shadow-md hover:border-emerald-500/20'
                                        }`}>
                                            <div className="flex items-center justify-between">
                                                <div className={`flex items-center gap-2 text-xs font-black uppercase tracking-widest ${isMobile ? 'text-[#44D62C]' : 'text-muted'}`}>
                                                    <Phone className={`h-3.5 w-3.5 ${isMobile ? 'text-[#44D62C]' : 'text-emerald-600'}`} />
                                                    <span>UPI Payment</span>
                                                </div>
                                                {!isMobile && <div className="w-8 h-8 rounded-full bg-emerald-50 flex items-center justify-center"><Phone className="h-4 w-4 text-emerald-600" /></div>}
                                            </div>
                                            <div className="flex flex-col h-full justify-center">
                                                <Input
                                                    label="UPI ID"
                                                    registration={register('upiId')}
                                                    placeholder="e.g. 9876543210@paytm"
                                                    className={isMobile ? 'bg-[#092c19] border-[#134426] text-white' : 'bg-page/30'}
                                                />
                                                <div className={`mt-6 p-4 rounded-xl border ${
                                                    isMobile ? 'bg-[#092c19] border-[#134426] text-[#44D62C]' : 'bg-emerald-50 border-emerald-100 text-emerald-700'
                                                }`}>
                                                    <p className="text-[11px] font-bold leading-relaxed">
                                                        * Please provide either Bank or UPI details to receive your referral reward after successful verification.
                                                    </p>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                    <Input
                                        label="Your Relation / Company"
                                        icon={<ShieldCheck className="h-5 w-5" />}
                                        requiredIndicator={true}
                                        registration={register('referrerRole', { required: 'This field is required' })}
                                        error={errors.referrerRole?.message}
                                        placeholder="e.g. Friend, Vendor Name"
                                        className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : 'bg-white border-border'}
                                    />
                                </div>
                            )}
                        </div>
                    )}

                    {/* Client Contact Info */}
                    <div className={`group rounded-3xl p-8 space-y-8 transition-all duration-300 ${
                        isMobile ? 'bg-[#092c19] border border-[#134426]' : 'bg-card shadow-card hover:shadow-2xl hover:shadow-emerald-900/5'
                    }`}>
                        <div className="flex items-center gap-3">
                            <div className="w-1.5 h-6 bg-[#44D62C] rounded-full" />
                            <h2 className={`text-lg font-black tracking-tight ${isMobile ? 'text-white' : 'text-primary-text'}`}>Client Contact Details</h2>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                             <Input
                                label="Full Name of the Client Contact Person"
                                icon={<User className="h-5 w-5" />}
                                requiredIndicator={true}
                                registration={register('contactPersonName', { required: 'Contact person name is required' })}
                                error={errors.contactPersonName?.message}
                                placeholder="Enter full name"
                                className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                            />
                            <Input
                                label="Designation of the Contact Person"
                                icon={<ShieldCheck className="h-5 w-5" />}
                                requiredIndicator={true}
                                registration={register('contactPersonDesignation', { required: 'Designation is required' })}
                                error={errors.contactPersonDesignation?.message}
                                placeholder="e.g. Secretary, Estate Manager"
                                className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                            />
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                            <Input
                                label="Email Address of the Client"
                                icon={<Mail className="h-5 w-5" />}
                                registration={register('clientEmail', { 
                                    pattern: { value: /^\S+@\S+$/i, message: 'Invalid email address' }
                                })}
                                error={errors.clientEmail?.message}
                                placeholder="client@example.com"
                                className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                            />
                             <Input
                                label="Phone Number of the Client"
                                icon={<Phone className="h-5 w-5" />}
                                requiredIndicator={true}
                                registration={register('clientPhone', { 
                                    required: 'Phone number is required',
                                    pattern: { value: /^[0-9]{10}$/, message: 'Must be 10 digits' }
                                })}
                                error={errors.clientPhone?.message}
                                placeholder="10 digit mobile number"
                                inputMode="numeric"
                                pattern="9999999999"
                                className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                            />
                        </div>
                    </div>

                    {/* Service & Community Info */}
                    <div className={`group rounded-3xl p-8 space-y-8 transition-all duration-300 ${
                        isMobile ? 'bg-[#092c19] border border-[#134426]' : 'bg-card shadow-card hover:shadow-2xl hover:shadow-emerald-900/5'
                    }`}>
                        <div className="flex items-center gap-3">
                            <div className="w-1.5 h-6 bg-[#44D62C] rounded-full" />
                            <h2 className={`text-lg font-black tracking-tight ${isMobile ? 'text-white' : 'text-primary-text'}`}>Service & Community Details</h2>
                        </div>

                        <Select
                            label="Services interested in"
                            icon={<Layers className="h-5 w-5" />}
                            requiredIndicator={true}
                            registration={register('serviceInterested', { required: 'Please select a service' })}
                            error={errors.serviceInterested?.message}
                            className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                        >
                            <option value="">Select a service...</option>
                            {SERVICE_OPTIONS.map(opt => (
                                <option key={opt} value={opt}>{opt}</option>
                            ))}
                        </Select>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
                            <Input
                                label="Name of the Residential Community"
                                icon={<Building className="h-5 w-5" />}
                                requiredIndicator={true}
                                registration={register('communityName', { required: 'Community name is required' })}
                                error={errors.communityName?.message}
                                placeholder="Enter community name"
                                className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                            />
                            <Select
                                label="Nature of Community"
                                icon={<Layout className="h-5 w-5" />}
                                requiredIndicator={true}
                                registration={register('communityNature', { required: 'Please select nature of community' })}
                                error={errors.communityNature?.message}
                                className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                            >
                                <option value="">Select nature...</option>
                                {COMMUNITY_NATURE_OPTIONS.map(opt => (
                                    <option key={opt} value={opt}>{opt}</option>
                                ))}
                            </Select>
                        </div>

                        <Input
                            label="Total Number of Units"
                            icon={<Hash className="h-5 w-5" />}
                            type="number"
                            registration={register('totalUnits', { min: { value: 1, message: 'Minimum 1 unit' } })}
                            error={errors.totalUnits?.message}
                            placeholder="e.g. 150"
                            className={isMobile ? 'bg-[#041b0f] border-[#134426] text-white' : ''}
                        />
                    </div>

                    {error && (
                        <div className="flex items-center gap-3 p-5 rounded-2xl bg-red-500/10 border border-red-500/20 text-red-500 text-sm animate-in fade-in slide-in-from-top-2">
                            <AlertCircle className="h-6 w-6 flex-shrink-0" />
                            <p className="font-bold">{error}</p>
                        </div>
                    )}

                    <Button 
                        type="submit" 
                        className="w-full h-14 text-base font-bold tracking-widest uppercase shadow-2xl active:scale-[0.99] transition-all bg-[#065f46] hover:bg-[#044e39] text-white border border-white/10 shadow-[0_4px_16px_rgba(6,95,70,0.3)] cursor-pointer"
                        isLoading={isSubmitting}
                    >
                        Submit Business Referral
                    </Button>
                </form>

                <PageFooter className="w-full flex-shrink-0 mt-8" />
            </div>
        </div>
    );
};

export default BusinessReferralForm;

