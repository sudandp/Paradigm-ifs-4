import { useDialog } from '../../hooks/useDialog';
import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Search, Edit2, Trash2, Box, RefreshCw, RotateCcw, Plus, Eye, X, Layers, List, Check, Tag, ChevronDown, Maximize2, Minimize2, Upload, Download, FileSpreadsheet, AlertCircle, CheckCircle2, FileText, BookOpen, Lock, Settings2, Calendar, QrCode, Copy, Factory, Zap, ZapOff, Cpu, Gauge, Shield, ShieldCheck, ShieldAlert, Camera, MapPin, PenTool, ListFilter, Sliders, Hash, Activity, Boxes, Thermometer, Droplets, ToggleLeft, ToggleRight, Wrench, Sparkles, Building2, CheckSquare, Clock, BatteryCharging, BatteryMedium, ArrowRightLeft, ArrowUpRight, GitFork, Split, BellRing, Radio, DoorClosed, Flame, Wind, Calculator, Scale, Volume2, CircuitBoard, SlidersHorizontal, AlertOctagon, Lightbulb, CheckCheck } from 'lucide-react';
import { HTMasterOption, HTMasterCategory, HTFieldTarget, CustomFieldSpec, HTFieldType } from '../../types/htYard';
import { htYardMasterDataService } from '../../services/htYardMasterDataService';
import { htYardFieldSpecService, CATEGORY_TO_MODULE_MAP } from '../../services/htYardFieldSpecService';
import { HT_YARD_FIELD_SPECS } from '../../config/htYardFieldSpecs';
import { useAuthStore } from '../../store/authStore';
import { api } from '../../services/api';
import { supabase } from '../../services/supabase';
import toast from 'react-hot-toast';
import MobileTopBar from '../../components/navigation/MobileTopBar';

const INITIAL_FIELD_TARGETS_MAP: Record<HTMasterCategory, HTFieldTarget[]> = {
  'RMUMD': [
    // 1. Equipment Details
    { key: 'mfr_name', label: 'Manufacturer Name', section: 'Equipment Details' },
    { key: 'capacity', label: 'Current Rating / Capacity', section: 'Equipment Details' },
    { key: 'no_of_ways', label: 'No. of Ways', section: 'Equipment Details' },
    { key: 'no_of_sections', label: 'No. of Sections', section: 'Equipment Details' },

    // 2. 7. Incoming OD 1 Details
    { key: 'cable_rating_rmu', label: 'RMU Cable Rating', section: '7. Incoming OD 1 Details' },
    { key: 'power_indicator', label: 'Power Line Indicators Details', section: '7. Incoming OD 1 Details' },
    { key: 'fault_indicator', label: 'Line Fault Indicator Details', section: '7. Incoming OD 1 Details' },
    { key: 'mf_meter', label: 'Multi Function Meter', section: '7. Incoming OD 1 Details' },
    { key: 'protection_relay', label: 'RMU Protection Relay Details', section: '7. Incoming OD 1 Details' },
    { key: 'sf6_status', label: 'SF-6 Status', section: '7. Incoming OD 1 Details' },
    { key: 'selector_switch', label: 'Selector Switch 1 & 2 Details', section: '7. Incoming OD 1 Details' },
    { key: 'line_charge_indicator', label: 'Line Charge Indicator', section: '7. Incoming OD 1 Details' },

    // 3. HT Control Components
    { key: 'control_mcb', label: "Control MCB's", section: 'HT Control Components' },
    { key: 'voltmeter', label: 'Volt Meter', section: 'HT Control Components' },
    { key: 'master_trip_relay', label: 'Master Trip Relay', section: 'HT Control Components' },
    { key: 'tc_supervision_relay', label: 'Trip Circuit Supervision Relay', section: 'HT Control Components' },
    { key: 'annunciator', label: 'Annunciator', section: 'HT Control Components' },
    { key: 'tr_protection_relay', label: 'Transformer Protection Relay', section: 'HT Control Components' },
    { key: 'selector_switch_relay', label: 'Selector Switch Relay', section: 'HT Control Components' },
    { key: 'power_pack_battery_backup', label: 'Power Pack With Battery Backup', section: 'HT Control Components' },
    { key: 'nonc_contactor', label: 'NO/NC Contactor', section: 'HT Control Components' },
    { key: 'relay_1', label: 'Relay 1', section: 'HT Control Components' },
    { key: 'acb_breaker_make', label: 'ACB Breaker Make', section: 'HT Control Components' },
    { key: 'vcb_breaker_make', label: 'VCB Breaker Make', section: 'HT Control Components' },

    // 4. Installation Condition
    { key: 'foundation_cond', label: 'Condition of Foundation', section: 'Installation Condition' },
    { key: 'cable_laying', label: 'Laying of Cables', section: 'Installation Condition' },
    { key: 'body_condition', label: 'Body Condition', section: 'Installation Condition' },
    { key: 'labelling', label: 'Labelling', section: 'Installation Condition' },

    // 5. Operation & Maintenance
    { key: 'door_condition', label: 'Condition of Doors', section: 'Operation & Maintenance' },

    // 6. Feeder & Section Blocks
    { key: 'outgoing', label: 'Outgoing', section: 'Feeder & Section Blocks' },
    { key: 'ic_og', label: 'I/C/OG', section: 'Feeder & Section Blocks' }
  ],
  'TRMaster Data': [
    // 1. Equipment Details
    { key: 'mfr_name', label: 'Manufacturer Name', section: 'Equipment Details' },
    { key: 'capacity', label: 'Capacity', section: 'Equipment Details' },
    { key: 'coil_material', label: 'Coil Winding Material', section: 'Equipment Details' },

    // 2. Equipment Accessories
    { key: 'oil_level_indicator', label: 'Oil Level Indicator', section: 'Equipment Accessories' },
    { key: 'oil_temp_indicator', label: 'Oil Temperature Indicator', section: 'Equipment Accessories' },
    { key: 'winding_temp_indicator', label: 'Winding Temperature Indicator', section: 'Equipment Accessories' },
    { key: 'prv', label: 'Pressure Relief Valve', section: 'Equipment Accessories' },
    { key: 'drain_valve', label: 'Drain Valve', section: 'Equipment Accessories' },
    { key: 'tap_changer', label: 'Tap Changer', section: 'Equipment Accessories' },
    { key: 'tap_position', label: 'Tap Position', section: 'Equipment Accessories' },
    { key: 'conservator_cond', label: 'Condition of Oil Conservator', section: 'Equipment Accessories' },
    { key: 'explosion_vent', label: 'Explosion Vent', section: 'Equipment Accessories' },
    { key: 'air_breather', label: 'Air Breather Silica Gel', section: 'Equipment Accessories' },
    { key: 'body_earth_terminals', label: 'Earthing Terminals Body', section: 'Equipment Accessories' },
    { key: 'neutral_earth_terminals', label: 'Earthing Terminals Neutral', section: 'Equipment Accessories' },
    { key: 'lifting_lugs', label: 'Lifting Lugs', section: 'Equipment Accessories' },

    // 3. Installation Condition
    { key: 'foundation_cond', label: 'Condition of Foundation', section: 'Installation Condition' },
    { key: 'cable_laying', label: 'Laying of Cables', section: 'Installation Condition' },
    { key: 'incoming_cable_fixing', label: 'Incoming Cable Fixing', section: 'Installation Condition' },
    { key: 'outgoing_cable_fixing', label: 'Outgoing Cable Fixing', section: 'Installation Condition' },
    { key: 'gland_condition', label: 'Cable Gland Condition', section: 'Installation Condition' },
    { key: 'gland_earthing', label: 'Cable Gland Earthing', section: 'Installation Condition' },
    { key: 'body_condition', label: 'Body Condition', section: 'Installation Condition' },

    // 4. Operation & Maintenance
    { key: 'silica_gel', label: 'Silica Gel Condition', section: 'Operation & Maintenance' },
    { key: 'oil_level', label: 'Oil Level', section: 'Operation & Maintenance' },
    { key: 'oil_leakage', label: 'Oil Leakage', section: 'Operation & Maintenance' },
    { key: 'humming_sound', label: 'Humming Sound', section: 'Operation & Maintenance' }
  ],
  'LTKMD': [
    // 1. Equipment Details
    { key: 'mfr_name', label: 'Manufacturer Name', section: 'Equipment Details' },
    { key: 'capacity', label: 'Capacity', section: 'Equipment Details' },

    // 2. Equipment Accessories
    { key: 'incomer_mccb_make', label: 'Incomer MCCB Make', section: 'Equipment Accessories' },
    { key: 'earth_leakage_relay', label: 'Earth Leakage Relay Make', section: 'Equipment Accessories' },
    { key: 'status', label: 'Status', section: 'Equipment Accessories', parentFieldKey: 'earth_leakage_relay' },
    { key: 'time_in_sec', label: 'Time in Sec', section: 'Equipment Accessories', parentFieldKey: 'earth_leakage_relay' },
    { key: 'voltmeter', label: 'Volt Meter', section: 'Equipment Accessories' },
    { key: 'ammeter', label: 'Ammeter', section: 'Equipment Accessories' },
    { key: 'mf_meter', label: 'Multi Function Meter', section: 'Equipment Accessories' },
    { key: 'selector_switch_make', label: 'Selector Switch Make', section: 'Equipment Accessories' },
    { key: 'bescom_master_meter', label: 'BESCOM Master Meter Details', section: 'Equipment Accessories' },
    { key: 'bus_coupler', label: 'Bus Coupler Details', section: 'Equipment Accessories' },
    { key: 'bescom_seal', label: 'BESCOM Seal', section: 'Equipment Accessories' },
    { key: 'ct_ratio', label: 'CT Ratio', section: 'Equipment Accessories' },
    { key: 'ct_constant', label: 'CT Constant', section: 'Equipment Accessories' },
    { key: 'ct_va', label: 'CT VA', section: 'Equipment Accessories' },
    { key: 'ct_cl', label: 'CT CL', section: 'Equipment Accessories' },
    { key: 'ct_classification', label: 'CT Classification', section: 'Equipment Accessories' },

    // 3. Capacitor Bank Details
    { key: 'pfc_controller', label: 'PFC Controller Make', section: 'Capacitor Bank Details' },
    { key: 'cap_bank_sizes', label: 'Capacitor Bank Sizes', section: 'Capacitor Bank Details' },
    { key: 'relay_timer_lvm', label: 'Relay / Timer / LVM', section: 'Capacitor Bank Details' },
    { key: 'outgoing_mccb_make', label: 'Outgoing MCCB Make', section: 'Capacitor Bank Details' },
    { key: 'outgoing_capacity', label: 'Outgoing Capacity', section: 'Capacitor Bank Details' },

    // 4. Installation Condition & Safety
    { key: 'cable_details', label: 'Cable Details (Rating & Cores)', section: 'Installation Condition & Safety' }
  ],
  'Cable Details': [
    { key: 'cable_rating_rmu', label: 'RMU Cable Rating', section: 'RMU Cable Details' },
    { key: 'cable_rating_transformer', label: 'Transformer Cable Details', section: 'Transformer Cable Details' },
    { key: 'cable_rating_ltkiosk', label: 'LT Kiosk Cable Details', section: 'LT Kiosk Cable Details' }
  ],
  'HTYardCommon': [
    { key: 'yard_cleanliness', label: 'Yard Cleanliness', section: 'Stage 1: Yard Infrastructure & Environment' },
    { key: 'fire_extinguishers', label: 'Fire Extinguishers', section: 'Stage 2: Safety & Initial Reports' }
  ],
  'VCB': [
    { key: 'mfr_name', label: 'Manufacturer Name', section: 'Equipment Details' },
    { key: 'capacity', label: 'Rated Current / Capacity', section: 'Equipment Details' },
    { key: 'breaking_capacity', label: 'Rated Short Circuit Breaking', section: 'Equipment Details' },
    { key: 'protection_relay', label: 'Protection Relay Details', section: 'VCB Control & Protection Components' },
    { key: 'tc_supervision_relay', label: 'Trip Circuit Supervision Relay', section: 'VCB Control & Protection Components' },
    { key: 'master_trip_relay', label: 'Master Trip Relay', section: 'VCB Control & Protection Components' },
    { key: 'control_mcb', label: 'Control MCBs', section: 'VCB Control & Protection Components' },
    { key: 'mf_meter', label: 'Multi Function Meter', section: 'VCB Control & Protection Components' },
    { key: 'voltmeter', label: 'Volt Meter', section: 'VCB Control & Protection Components' },
    { key: 'ammeter', label: 'Ammeter', section: 'VCB Control & Protection Components' },
    { key: 'power_indicator', label: 'Power Line / Phase Indicating Lamps', section: 'VCB Control & Protection Components' },
    { key: 'vacuum_status', label: 'Vacuum Interrupter / Bottle Condition', section: 'VCB Control & Protection Components' },
    { key: 'foundation_cond', label: 'Condition of Foundation', section: 'Installation Condition & Safety' },
    { key: 'cable_laying', label: 'Laying of Cables', section: 'Installation Condition & Safety' },
    { key: 'gland_condition', label: 'Cable Gland & Earthing', section: 'Installation Condition & Safety' },
    { key: 'body_condition', label: 'Body Condition & Enclosure', section: 'Installation Condition & Safety' },
    { key: 'labelling', label: 'Labelling & Danger Notice', section: 'Installation Condition & Safety' },
    { key: 'door_condition', label: 'Condition of Doors & Safety Interlocks', section: 'Operation & Maintenance' }
  ],
  'Switchgear': [
    { key: 'mfr_name', label: 'Manufacturer Name', section: 'Equipment Details' },
    { key: 'capacity', label: 'Rated Busbar Current / Capacity', section: 'Equipment Details' },
    { key: 'no_of_panels', label: 'No. of Panels / Incomers', section: 'Equipment Details' },
    { key: 'protection_relay', label: 'Protection Relay Details', section: 'Switchgear Components & Relays' },
    { key: 'mf_meter', label: 'Multi Function Meter', section: 'Switchgear Components & Relays' },
    { key: 'control_mcb', label: 'Control MCBs', section: 'Switchgear Components & Relays' },
    { key: 'annunciator', label: 'Annunciator Panel', section: 'Switchgear Components & Relays' },
    { key: 'selector_switch', label: 'Selector Switch Details', section: 'Switchgear Components & Relays' },
    { key: 'power_indicator', label: 'Phase Indicating Lamps', section: 'Switchgear Components & Relays' },
    { key: 'foundation_cond', label: 'Condition of Foundation', section: 'Installation Condition & Safety' },
    { key: 'cable_laying', label: 'Laying of Cables', section: 'Installation Condition & Safety' },
    { key: 'body_condition', label: 'Body Condition & IP Enclosure', section: 'Installation Condition & Safety' },
    { key: 'body_earth_terminals', label: 'Earthing Copper Bus Connections', section: 'Installation Condition & Safety' },
    { key: 'labelling', label: 'Labelling & Mimic Bus', section: 'Installation Condition & Safety' },
    { key: 'door_condition', label: 'Condition of Doors & Interlocks', section: 'Operation & Maintenance' }
  ],
  'HT_Panel': [
    { key: 'mfr_name', label: 'Manufacturer Name', section: 'Equipment Details' },
    { key: 'capacity', label: 'Rated Voltage / Capacity', section: 'Equipment Details' },
    { key: 'breaker_type', label: 'Breaker Mechanism', section: 'Equipment Details' },
    { key: 'protection_relay', label: 'Overcurrent & Earth Fault Relay', section: 'Protection & Metering' },
    { key: 'master_trip_relay', label: 'Master Trip Relay', section: 'Protection & Metering' },
    { key: 'mf_meter', label: 'Multi Function Meter', section: 'Protection & Metering' },
    { key: 'control_mcb', label: 'Control MCBs', section: 'Protection & Metering' },
    { key: 'power_pack_battery_backup', label: 'Power Pack / Battery Backup', section: 'Protection & Metering' },
    { key: 'power_indicator', label: 'Line Charge / Indication Lamps', section: 'Protection & Metering' },
    { key: 'foundation_cond', label: 'Foundation Plinth Condition', section: 'Installation Condition & Grounding' },
    { key: 'cable_laying', label: 'Laying of Cables', section: 'Installation Condition & Grounding' },
    { key: 'gland_earthing', label: 'Cable Gland & Double Earthing', section: 'Installation Condition & Grounding' },
    { key: 'body_condition', label: 'Body Condition & Powder Coating', section: 'Installation Condition & Grounding' },
    { key: 'body_earth_terminals', label: 'Earthing Busbar Connection', section: 'Installation Condition & Grounding' },
    { key: 'labelling', label: 'Danger Notice & Labelling', section: 'Installation Condition & Grounding' },
    { key: 'door_condition', label: 'Door Gaskets & Locks Condition', section: 'Operation & Maintenance' }
  ],
  'Meter_Cubicle': [
    { key: 'mfr_name', label: 'Manufacturer Name', section: 'Equipment Details' },
    { key: 'capacity', label: 'Voltage Class / Ratio', section: 'Equipment Details' },
    { key: 'bescom_master_meter', label: 'Master Meter Make & Model', section: 'Metering CT/PT & Seals' },
    { key: 'bescom_seal', label: 'Metering Seal Condition', section: 'Metering CT/PT & Seals' },
    { key: 'ct_ratio', label: 'CT Ratio', section: 'Metering CT/PT & Seals' },
    { key: 'ct_constant', label: 'CT Constant', section: 'Metering CT/PT & Seals' },
    { key: 'ct_cl', label: 'Accuracy Class', section: 'Metering CT/PT & Seals' },
    { key: 'ct_va', label: 'CT Burden (VA)', section: 'Metering CT/PT & Seals' },
    { key: 'mf_meter', label: 'Multi Function Check Meter', section: 'Metering CT/PT & Seals' },
    { key: 'foundation_cond', label: 'Condition of Foundation', section: 'Installation Condition & Safety' },
    { key: 'cable_laying', label: 'Laying of Cables', section: 'Installation Condition & Safety' },
    { key: 'body_condition', label: 'Body Condition & Sealing Loop', section: 'Installation Condition & Safety' },
    { key: 'body_earth_terminals', label: 'Dual Body Grounding Terminals', section: 'Installation Condition & Safety' },
    { key: 'labelling', label: 'Labelling & Danger Caution Notice', section: 'Installation Condition & Safety' },
    { key: 'door_condition', label: 'Door Condition & Glass Viewing Port', section: 'Operation & Maintenance' }
  ],
  'CSS': [
    { key: 'mfr_name', label: 'Manufacturer Name', section: 'Equipment Details' },
    { key: 'capacity', label: 'Transformer Rating (kVA)', section: 'Equipment Details' },
    { key: 'coil_material', label: 'Transformer Winding Material', section: 'Equipment Details' },
    { key: 'sf6_status', label: 'MV RMU / Breaker Gas Status', section: 'MV & Transformer Section' },
    { key: 'protection_relay', label: 'Protection Relay Details', section: 'MV & Transformer Section' },
    { key: 'oil_temp_indicator', label: 'Oil Temperature Indicator', section: 'MV & Transformer Section' },
    { key: 'prv', label: 'Pressure Relief Device (PRV)', section: 'MV & Transformer Section' },
    { key: 'air_breather', label: 'Silica Gel Breather Condition', section: 'MV & Transformer Section' },
    { key: 'incomer_mccb_make', label: 'Incomer ACB / MCCB Rating & Make', section: 'LV & Capacitor Section' },
    { key: 'cap_bank_sizes', label: 'APFC / Capacitor Bank Sizes', section: 'LV & Capacitor Section' },
    { key: 'mf_meter', label: 'Multi Function Meter', section: 'LV & Capacitor Section' },
    { key: 'voltmeter', label: 'Volt Meter', section: 'LV & Capacitor Section' },
    { key: 'ammeter', label: 'Ammeter', section: 'LV & Capacitor Section' },
    { key: 'control_mcb', label: 'Control MCBs', section: 'LV & Capacitor Section' },
    { key: 'foundation_cond', label: 'Plinth Foundation & Oil Sump', section: 'Enclosure, Foundation & Safety' },
    { key: 'cable_laying', label: 'Laying of MV / LV Cables', section: 'Enclosure, Foundation & Safety' },
    { key: 'body_condition', label: 'Kiosk Enclosure Paint & IP Seal', section: 'Enclosure, Foundation & Safety' },
    { key: 'body_earth_terminals', label: 'Earthing Terminals & Ground Grid', section: 'Enclosure, Foundation & Safety' },
    { key: 'labelling', label: 'Danger Board & Signage', section: 'Enclosure, Foundation & Safety' },
    { key: 'door_condition', label: 'Condition of Louvers, Doors & Locks', section: 'Operation & Maintenance' }
  ]
};

export const getFieldIconAndStyle = (group: { fieldKey?: string; label?: string; fieldType?: string; section?: string }) => {
  const key = (group.fieldKey || '').toLowerCase();
  const label = (group.label || '').toLowerCase();
  const type = (group.fieldType || '').toLowerCase();

  // 1. Emergency Trip Button
  if (key.includes('emergency') || label.includes('emergency')) {
    return {
      icon: AlertOctagon,
      bgColor: 'bg-red-50 dark:bg-red-950/50',
      activeBg: 'bg-red-600 shadow-red-600/20',
      textColor: 'text-red-600 dark:text-red-400',
      borderColor: 'border-red-200 dark:border-red-800/60',
    };
  }

  // 2. Master Trip Relay (Lockout Relay - 86)
  if (key.includes('master_trip') || label.includes('master trip')) {
    return {
      icon: ZapOff,
      bgColor: 'bg-rose-50 dark:bg-rose-950/50',
      activeBg: 'bg-rose-600 shadow-rose-600/20',
      textColor: 'text-rose-600 dark:text-rose-400',
      borderColor: 'border-rose-200 dark:border-rose-800/60',
    };
  }

  // 3. Trip Circuit Supervision Relay (TCS - 95 / Circuit Watch)
  if (key.includes('tc_supervision') || key.includes('supervision') || label.includes('supervision')) {
    return {
      icon: Radio,
      bgColor: 'bg-sky-50 dark:bg-sky-950/50',
      activeBg: 'bg-sky-600 shadow-sky-600/20',
      textColor: 'text-sky-600 dark:text-sky-400',
      borderColor: 'border-sky-200 dark:border-sky-800/60',
    };
  }

  // 4. Annunciator Panel (Alarm warning window)
  if (key.includes('annunciator') || label.includes('annunciator')) {
    return {
      icon: BellRing,
      bgColor: 'bg-amber-50 dark:bg-amber-950/50',
      activeBg: 'bg-amber-600 shadow-amber-600/20',
      textColor: 'text-amber-600 dark:text-amber-400',
      borderColor: 'border-amber-200 dark:border-amber-800/60',
    };
  }

  // 5. Space Heater / Panel Heater / Heater MCB
  if (key.includes('heater') || label.includes('heater')) {
    return {
      icon: Flame,
      bgColor: 'bg-orange-50 dark:bg-orange-950/50',
      activeBg: 'bg-orange-600 shadow-orange-600/20',
      textColor: 'text-orange-600 dark:text-orange-400',
      borderColor: 'border-orange-200 dark:border-orange-800/60',
    };
  }

  // 6. DC to DC Converter / Power Converters
  if (key.includes('dc_converter') || key.includes('converter') || label.includes('converter')) {
    return {
      icon: Cpu,
      bgColor: 'bg-indigo-50 dark:bg-indigo-950/50',
      activeBg: 'bg-indigo-600 shadow-indigo-600/20',
      textColor: 'text-indigo-600 dark:text-indigo-400',
      borderColor: 'border-indigo-200 dark:border-indigo-800/60',
    };
  }

  // 7. Input AC Protector / Surge Suppressor
  if (key.includes('protector') || key.includes('surge') || label.includes('protector')) {
    return {
      icon: Shield,
      bgColor: 'bg-teal-50 dark:bg-teal-950/50',
      activeBg: 'bg-teal-600 shadow-teal-600/20',
      textColor: 'text-teal-600 dark:text-teal-400',
      borderColor: 'border-teal-200 dark:border-teal-800/60',
    };
  }

  // 8. Battery Charger / Power Pack Backup
  if (key.includes('power_pack') || key.includes('battery_charger') || label.includes('power pack') || label.includes('battery charger')) {
    return {
      icon: BatteryCharging,
      bgColor: 'bg-emerald-50 dark:bg-emerald-950/50',
      activeBg: 'bg-emerald-600 shadow-emerald-600/20',
      textColor: 'text-emerald-600 dark:text-emerald-400',
      borderColor: 'border-emerald-200 dark:border-emerald-800/60',
    };
  }

  // 9. Control Battery Bank / Station Battery
  if (key.includes('battery') || label.includes('battery')) {
    return {
      icon: BatteryMedium,
      bgColor: 'bg-emerald-50 dark:bg-emerald-950/50',
      activeBg: 'bg-emerald-600 shadow-emerald-600/20',
      textColor: 'text-emerald-600 dark:text-emerald-400',
      borderColor: 'border-emerald-200 dark:border-emerald-800/60',
    };
  }

  // 10. ACB Breaker (Air Circuit Breaker)
  if (key.includes('acb') || label.includes('acb')) {
    return {
      icon: ToggleRight,
      bgColor: 'bg-cyan-50 dark:bg-cyan-950/50',
      activeBg: 'bg-cyan-600 shadow-cyan-600/20',
      textColor: 'text-cyan-700 dark:text-cyan-300',
      borderColor: 'border-cyan-200 dark:border-cyan-800/60',
    };
  }

  // 11. VCB Breaker (Vacuum Circuit Breaker)
  if (key.includes('vcb') || label.includes('vcb') || key.includes('vacuum') || label.includes('vacuum')) {
    return {
      icon: ToggleRight,
      bgColor: 'bg-blue-50 dark:bg-blue-950/50',
      activeBg: 'bg-blue-600 shadow-blue-600/20',
      textColor: 'text-blue-700 dark:text-blue-300',
      borderColor: 'border-blue-200 dark:border-blue-800/60',
    };
  }

  // 12. MCCB / MCB Breakers (Control MCB, Incomer MCCB, Outgoing MCCB)
  if (key.includes('mcb') || key.includes('mccb') || key.includes('breaker') || label.includes('mcb') || label.includes('mccb') || label.includes('breaker')) {
    return {
      icon: ToggleRight,
      bgColor: 'bg-teal-50 dark:bg-teal-950/50',
      activeBg: 'bg-teal-600 shadow-teal-600/20',
      textColor: 'text-teal-700 dark:text-teal-300',
      borderColor: 'border-teal-200 dark:border-teal-800/60',
    };
  }

  // 13. NO/NC Contactor
  if (key.includes('contactor') || key.includes('nonc') || key.includes('no_nc') || label.includes('contactor') || label.includes('no/nc')) {
    return {
      icon: ToggleLeft,
      bgColor: 'bg-amber-50 dark:bg-amber-950/50',
      activeBg: 'bg-amber-600 shadow-amber-600/20',
      textColor: 'text-amber-700 dark:text-amber-300',
      borderColor: 'border-amber-200 dark:border-amber-800/60',
    };
  }

  // 14. Selector Switch 1 / 2 / Make
  if (key.includes('selector_switch') || label.includes('selector switch')) {
    return {
      icon: key.includes('_2') || label.includes(' 2') ? Sliders : SlidersHorizontal,
      bgColor: 'bg-orange-50 dark:bg-orange-950/50',
      activeBg: 'bg-orange-600 shadow-orange-600/20',
      textColor: 'text-orange-600 dark:text-orange-400',
      borderColor: 'border-orange-200 dark:border-orange-800/60',
    };
  }

  // 15. Testing Connections / Test Terminal Block (TTB)
  if (key.includes('testing') || key.includes('test') || label.includes('testing')) {
    return {
      icon: Wrench,
      bgColor: 'bg-slate-100 dark:bg-slate-800/60',
      activeBg: 'bg-slate-700 shadow-slate-700/20',
      textColor: 'text-slate-700 dark:text-slate-300',
      borderColor: 'border-slate-200 dark:border-slate-700/60',
    };
  }

  // 16. CT Chamber / PT Chamber / Busbar Chamber
  if (key.includes('chamber') || label.includes('chamber')) {
    return {
      icon: Boxes,
      bgColor: 'bg-emerald-50 dark:bg-emerald-950/50',
      activeBg: 'bg-emerald-600 shadow-emerald-600/20',
      textColor: 'text-emerald-700 dark:text-emerald-300',
      borderColor: 'border-emerald-200 dark:border-emerald-800/60',
    };
  }

  // 17. Multi Function Meter 1 & 2 / Volt Meter / Ammeter
  if (key.includes('mf_meter_2') || label.includes('meter 2')) {
    return {
      icon: Gauge,
      bgColor: 'bg-sky-50 dark:bg-sky-950/50',
      activeBg: 'bg-sky-600 shadow-sky-600/20',
      textColor: 'text-sky-600 dark:text-sky-400',
      borderColor: 'border-sky-200 dark:border-sky-800/60',
    };
  }
  if (key.includes('meter') || key.includes('voltmeter') || key.includes('ammeter') || label.includes('meter') || label.includes('volt meter') || label.includes('ammeter')) {
    return {
      icon: Activity,
      bgColor: 'bg-blue-50 dark:bg-blue-950/50',
      activeBg: 'bg-blue-600 shadow-blue-600/20',
      textColor: 'text-blue-600 dark:text-blue-400',
      borderColor: 'border-blue-200 dark:border-blue-800/60',
    };
  }

  // 18. Line Charge Indicator / Indication Lamps / Phase Lamps
  if (key.includes('power_indicator') || key.includes('line_charge') || key.includes('lamp') || key.includes('indicat') || label.includes('lamp') || label.includes('line charge') || label.includes('indicat')) {
    return {
      icon: Lightbulb,
      bgColor: 'bg-amber-50 dark:bg-amber-950/50',
      activeBg: 'bg-amber-600 shadow-amber-600/20',
      textColor: 'text-amber-600 dark:text-amber-400',
      borderColor: 'border-amber-200 dark:border-amber-800/60',
    };
  }

  // 19. Protection Relays (Transformer Protection, Earth Leakage, Overcurrent, Relay 1)
  if (key.includes('tr_protection') || label.includes('transformer protection')) {
    return {
      icon: ShieldCheck,
      bgColor: 'bg-emerald-50 dark:bg-emerald-950/50',
      activeBg: 'bg-emerald-600 shadow-emerald-600/20',
      textColor: 'text-emerald-600 dark:text-emerald-400',
      borderColor: 'border-emerald-200 dark:border-emerald-800/60',
    };
  }
  if (key.includes('relay') || key.includes('protection') || label.includes('relay') || label.includes('protection')) {
    return {
      icon: ShieldCheck,
      bgColor: 'bg-red-50 dark:bg-red-950/50',
      activeBg: 'bg-red-600 shadow-red-600/20',
      textColor: 'text-red-600 dark:text-red-400',
      borderColor: 'border-red-200 dark:border-red-800/60',
    };
  }

  // 20. Feeder / Outgoing / Incoming / I/C/OG / Bus Coupler
  if (key.includes('outgoing') || key.includes('ic_og') || key.includes('incoming') || key.includes('incomer') || key.includes('bus_coupler') || label.includes('outgoing') || label.includes('i/c/og') || label.includes('incoming') || label.includes('bus coupler')) {
    return {
      icon: ArrowRightLeft,
      bgColor: 'bg-sky-50 dark:bg-sky-950/50',
      activeBg: 'bg-sky-600 shadow-sky-600/20',
      textColor: 'text-sky-600 dark:text-sky-400',
      borderColor: 'border-sky-200 dark:border-sky-800/60',
    };
  }

  // 21. Fire Extinguishers
  if (key.includes('fire') || label.includes('fire')) {
    return {
      icon: Flame,
      bgColor: 'bg-red-50 dark:bg-red-950/50',
      activeBg: 'bg-red-600 shadow-red-600/20',
      textColor: 'text-red-600 dark:text-red-400',
      borderColor: 'border-red-200 dark:border-red-800/60',
    };
  }

  // 22. Temperature (Oil / Winding)
  if (key.includes('temp') || label.includes('temp') || label.includes('temperature')) {
    return {
      icon: Thermometer,
      bgColor: 'bg-rose-50 dark:bg-rose-950/50',
      activeBg: 'bg-rose-600 shadow-rose-600/20',
      textColor: 'text-rose-600 dark:text-rose-400',
      borderColor: 'border-rose-200 dark:border-rose-800/60',
    };
  }

  // 23. Oil Level / Oil Leakage / Conservator / Drain Valve
  if (key.includes('oil') || key.includes('conservator') || key.includes('drain_valve') || label.includes('oil') || label.includes('conservator') || label.includes('drain valve')) {
    return {
      icon: Droplets,
      bgColor: 'bg-sky-50 dark:bg-sky-950/50',
      activeBg: 'bg-sky-600 shadow-sky-600/20',
      textColor: 'text-sky-600 dark:text-sky-400',
      borderColor: 'border-sky-200 dark:border-sky-800/60',
    };
  }

  // 24. Pressure Relief Valve (PRV) / SF6 Gas / Explosion Vent
  if (key.includes('prv') || key.includes('pressure') || key.includes('sf6') || key.includes('explosion_vent') || key.includes('gas') || label.includes('prv') || label.includes('pressure') || label.includes('sf-6') || label.includes('sf6') || label.includes('vent') || label.includes('gas')) {
    return {
      icon: Gauge,
      bgColor: 'bg-teal-50 dark:bg-teal-950/50',
      activeBg: 'bg-teal-600 shadow-teal-600/20',
      textColor: 'text-teal-600 dark:text-teal-400',
      borderColor: 'border-teal-200 dark:border-teal-800/60',
    };
  }

  // 25. Silica Gel Breather / Air Breather / Ventilation / Louvers
  if (key.includes('silica') || key.includes('breather') || key.includes('louver') || label.includes('silica') || label.includes('breather') || label.includes('louver')) {
    return {
      icon: Wind,
      bgColor: 'bg-cyan-50 dark:bg-cyan-950/50',
      activeBg: 'bg-cyan-600 shadow-cyan-600/20',
      textColor: 'text-cyan-600 dark:text-cyan-400',
      borderColor: 'border-cyan-200 dark:border-cyan-800/60',
    };
  }

  // 26. CT / PT / Ratio / APFC / Capacitor Bank
  if (key.includes('ct_') || key.includes('ratio') || key.includes('constant') || key.includes('cap_bank') || key.includes('pfc') || label.includes('ct ratio') || label.includes('ct constant') || label.includes('ct va') || label.includes('ct cl') || label.includes('capacitor bank') || label.includes('apfc') || label.includes('pfc controller')) {
    return {
      icon: Calculator,
      bgColor: 'bg-emerald-50 dark:bg-emerald-950/50',
      activeBg: 'bg-emerald-600 shadow-emerald-600/20',
      textColor: 'text-emerald-600 dark:text-emerald-400',
      borderColor: 'border-emerald-200 dark:border-emerald-800/60',
    };
  }

  // 27. Sound / Humming
  if (key.includes('sound') || key.includes('humming') || label.includes('sound') || label.includes('humming')) {
    return {
      icon: Volume2,
      bgColor: 'bg-slate-100 dark:bg-slate-800/60',
      activeBg: 'bg-slate-700 shadow-slate-700/20',
      textColor: 'text-slate-700 dark:text-slate-300',
      borderColor: 'border-slate-200 dark:border-slate-700/60',
    };
  }

  // 28. Earthing / Ground Grid / Terminals / Copper Bus
  if (key.includes('earth') || key.includes('ground') || label.includes('earth') || label.includes('ground')) {
    return {
      icon: Wrench,
      bgColor: 'bg-emerald-50 dark:bg-emerald-950/50',
      activeBg: 'bg-emerald-600 shadow-emerald-600/20',
      textColor: 'text-emerald-600 dark:text-emerald-400',
      borderColor: 'border-emerald-200 dark:border-emerald-800/60',
    };
  }

  // 29. Doors / Locks / Safety Interlocks
  if (key.includes('door') || key.includes('lock') || label.includes('door') || label.includes('lock') || label.includes('interlock')) {
    return {
      icon: DoorClosed,
      bgColor: 'bg-slate-100 dark:bg-slate-800/60',
      activeBg: 'bg-slate-700 shadow-slate-700/20',
      textColor: 'text-slate-700 dark:text-slate-300',
      borderColor: 'border-slate-200 dark:border-slate-700/60',
    };
  }

  // 30. Seals, Signage & Danger Board
  if (key.includes('seal') || key.includes('label') || key.includes('danger') || key.includes('signage') || label.includes('seal') || label.includes('label') || label.includes('danger') || label.includes('signage')) {
    return {
      icon: CheckSquare,
      bgColor: 'bg-amber-50 dark:bg-amber-950/50',
      activeBg: 'bg-amber-600 shadow-amber-600/20',
      textColor: 'text-amber-600 dark:text-amber-400',
      borderColor: 'border-amber-200 dark:border-amber-800/60',
    };
  }

  // 31. Tap Changer / Tap Position
  if (key.includes('tap_') || label.includes('tap changer') || label.includes('tap position')) {
    return {
      icon: Sliders,
      bgColor: 'bg-indigo-50 dark:bg-indigo-950/50',
      activeBg: 'bg-indigo-600 shadow-indigo-600/20',
      textColor: 'text-indigo-600 dark:text-indigo-400',
      borderColor: 'border-indigo-200 dark:border-indigo-800/60',
    };
  }

  // 32. Manufacturer / OEM / Brand
  if (key.includes('mfr') || key.includes('make') || key.includes('brand') || label.includes('manufacturer') || label.includes('make') || label.includes('brand')) {
    return {
      icon: Factory,
      bgColor: 'bg-indigo-50 dark:bg-indigo-950/50',
      activeBg: 'bg-indigo-600 shadow-indigo-600/20',
      textColor: 'text-indigo-600 dark:text-indigo-400',
      borderColor: 'border-indigo-200 dark:border-indigo-800/60',
    };
  }

  // 33. Year / Date / Commissioning / Time in Sec
  if (type === 'date' || key.includes('year') || key.includes('date') || key.includes('mfg') || key.includes('time') || label.includes('year') || label.includes('date') || label.includes('age') || label.includes('time')) {
    return {
      icon: key.includes('time') || label.includes('time') || label.includes('sec') ? Clock : Calendar,
      bgColor: 'bg-amber-50 dark:bg-amber-950/50',
      activeBg: 'bg-amber-600 shadow-amber-600/20',
      textColor: 'text-amber-600 dark:text-amber-400',
      borderColor: 'border-amber-200 dark:border-amber-800/60',
    };
  }

  // 34. Serial Number / Asset Tag / QR Code
  if (key.includes('serial') || key.includes('sl_no') || key.includes('tag') || key.includes('qr') || key.includes('barcode') || label.includes('serial') || label.includes('sl no') || label.includes('tag') || label.includes('asset')) {
    return {
      icon: QrCode,
      bgColor: 'bg-cyan-50 dark:bg-cyan-950/50',
      activeBg: 'bg-cyan-600 shadow-cyan-600/20',
      textColor: 'text-cyan-600 dark:text-cyan-400',
      borderColor: 'border-cyan-200 dark:border-cyan-800/60',
    };
  }

  // 35. Capacity / Current Rating / Voltage / Power / kVA
  if (key.includes('capacity') || key.includes('rating') || key.includes('volt') || key.includes('current') || key.includes('power') || key.includes('amp') || key.includes('kva') || label.includes('capacity') || label.includes('rating') || label.includes('current') || label.includes('voltage') || label.includes('kva') || label.includes('power')) {
    return {
      icon: Zap,
      bgColor: 'bg-emerald-50 dark:bg-emerald-950/50',
      activeBg: 'bg-emerald-600 shadow-emerald-600/20',
      textColor: 'text-emerald-600 dark:text-emerald-400',
      borderColor: 'border-emerald-200 dark:border-emerald-800/60',
    };
  }

  // 36. Model Number / Spec
  if (key.includes('model') || key.includes('spec') || key.includes('catalog') || label.includes('model') || label.includes('spec')) {
    return {
      icon: Cpu,
      bgColor: 'bg-sky-50 dark:bg-sky-950/50',
      activeBg: 'bg-sky-600 shadow-sky-600/20',
      textColor: 'text-sky-600 dark:text-sky-400',
      borderColor: 'border-sky-200 dark:border-sky-800/60',
    };
  }

  // 37. Cables / Foundation / Glands / Plinth / Winding Coil Material
  if (key.includes('cable') || key.includes('gland') || key.includes('foundation') || key.includes('laying') || key.includes('coil') || label.includes('cable') || label.includes('gland') || label.includes('foundation') || label.includes('laying') || label.includes('winding material') || label.includes('coil')) {
    return {
      icon: Layers,
      bgColor: 'bg-slate-100 dark:bg-slate-800/60',
      activeBg: 'bg-slate-700 shadow-slate-700/20',
      textColor: 'text-slate-700 dark:text-slate-300',
      borderColor: 'border-slate-200 dark:border-slate-700/60',
    };
  }

  // 38. Cleanliness / Yard Infrastructure
  if (key.includes('clean') || label.includes('clean')) {
    return {
      icon: Sparkles,
      bgColor: 'bg-teal-50 dark:bg-teal-950/50',
      activeBg: 'bg-teal-600 shadow-teal-600/20',
      textColor: 'text-teal-600 dark:text-teal-400',
      borderColor: 'border-teal-200 dark:border-teal-800/60',
    };
  }

  // 39. No of Ways / Sections / Count / Numbers / Panels
  if (type === 'number' || key.includes('no_of') || key.includes('count') || key.includes('section') || key.includes('panel') || label.includes('no. of') || label.includes('sections') || label.includes('ways') || label.includes('panels')) {
    return {
      icon: Hash,
      bgColor: 'bg-teal-50 dark:bg-teal-950/50',
      activeBg: 'bg-teal-600 shadow-teal-600/20',
      textColor: 'text-teal-600 dark:text-teal-400',
      borderColor: 'border-teal-200 dark:border-teal-800/60',
    };
  }

  // 40. Photo / Camera
  if (type === 'photo' || key.includes('photo') || key.includes('image') || label.includes('photo') || label.includes('picture')) {
    return {
      icon: Camera,
      bgColor: 'bg-pink-50 dark:bg-pink-950/50',
      activeBg: 'bg-pink-600 shadow-pink-600/20',
      textColor: 'text-pink-600 dark:text-pink-400',
      borderColor: 'border-pink-200 dark:border-pink-800/60',
    };
  }

  // 41. GPS / Location / Geo
  if (type === 'gps_location' || key.includes('gps') || key.includes('location') || label.includes('gps') || label.includes('location') || label.includes('geo')) {
    return {
      icon: MapPin,
      bgColor: 'bg-red-50 dark:bg-red-950/50',
      activeBg: 'bg-red-600 shadow-red-600/20',
      textColor: 'text-red-600 dark:text-red-400',
      borderColor: 'border-red-200 dark:border-red-800/60',
    };
  }

  // 42. Digital Signature / Signoff
  if (type === 'digital_signature' || key.includes('sign') || label.includes('signature') || label.includes('signoff')) {
    return {
      icon: PenTool,
      bgColor: 'bg-emerald-50 dark:bg-emerald-950/50',
      activeBg: 'bg-emerald-600 shadow-emerald-600/20',
      textColor: 'text-emerald-600 dark:text-emerald-400',
      borderColor: 'border-emerald-200 dark:border-emerald-800/60',
    };
  }

  // 43. Textarea / Remarks / Notes / Description
  if (type === 'textarea' || key.includes('remark') || key.includes('desc') || key.includes('note') || label.includes('remark') || label.includes('note')) {
    return {
      icon: FileText,
      bgColor: 'bg-orange-50 dark:bg-orange-950/50',
      activeBg: 'bg-orange-600 shadow-orange-600/20',
      textColor: 'text-orange-600 dark:text-orange-400',
      borderColor: 'border-orange-200 dark:border-orange-800/60',
    };
  }

  // 44. Dropdown / Select fallback
  if (type === 'select' || type === 'searchable_select' || type === 'cascading_select') {
    return {
      icon: ListFilter,
      bgColor: 'bg-blue-50 dark:bg-blue-950/50',
      activeBg: 'bg-blue-600 shadow-blue-600/20',
      textColor: 'text-blue-600 dark:text-blue-400',
      borderColor: 'border-blue-200 dark:border-blue-800/60',
    };
  }

  // Default Fallback
  return {
    icon: Sliders,
    bgColor: 'bg-teal-50 dark:bg-teal-950/50',
    activeBg: 'bg-teal-600 shadow-teal-600/20',
    textColor: 'text-teal-600 dark:text-teal-400',
    borderColor: 'border-teal-200 dark:border-teal-800/60',
  };
};

export const HTMasterDataAdmin: React.FC = () => {
  const [activeTab, setActiveTab] = useState<HTMasterCategory>('RMUMD');
  const [options, setOptions] = useState<HTMasterOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grouped' | 'flat'>('grouped');

  const [selectedSection, setSelectedSection] = useState<string>('All');
  const [selectedFieldKey, setSelectedFieldKey] = useState<string>('All');
  const [fieldTargetsMap, setFieldTargetsMap] = useState<Record<string, HTFieldTarget[]>>(() => {
    try {
      const saved = localStorage.getItem('ht_custom_field_targets');
      if (saved) {
        const parsed = JSON.parse(saved);
        const merged: Record<string, HTFieldTarget[]> = { ...INITIAL_FIELD_TARGETS_MAP };
        Object.keys(parsed).forEach((cat) => {
          const defaultList = merged[cat] || [];
          const customList: HTFieldTarget[] = parsed[cat] || [];
          const defaultKeyMap = new Map(defaultList.map(t => [t.key, t]));

          const mergedList: HTFieldTarget[] = defaultList.map(d => {
            const override = customList.find(c => c.key === d.key);
            return override ? { ...d, label: override.label || d.label, section: override.section || d.section } : d;
          });

          customList.forEach(c => {
            if (!defaultKeyMap.has(c.key)) {
              mergedList.push(c);
            }
          });
          merged[cat] = mergedList;
        });
        return merged;
      }
    } catch (err) {
      console.debug('Failed to parse ht_custom_field_targets', err);
    }
    return INITIAL_FIELD_TARGETS_MAP;
  });

  // Accordion state
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({});
  const [quickAddInputs, setQuickAddInputs] = useState<Record<string, string>>({});

  const { user: currentUser, loginWithPasscode } = useAuthStore();

  // Delete Password Modal state
  const [deletePasswordModal, setDeletePasswordModal] = useState<{
    isOpen: boolean;
    type: 'CATEGORY' | 'OPTION' | 'FIELD';
    targetName: string;
    targetId?: string;
    passwordInput: string;
    isVerifying: boolean;
  }>({
    isOpen: false,
    type: 'OPTION',
    targetName: '',
    passwordInput: '',
    isVerifying: false
  });

  // Modals
  const [showAddModal, setShowAddModal] = useState(false);
  const showAddModalDialogRef = useDialog(!!showAddModal, () => setShowAddModal(false));
  const [showAddTargetModal, setShowAddTargetModal] = useState(false);
  const showAddTargetModalDialogRef = useDialog(!!showAddTargetModal, () => setShowAddTargetModal(false));
  const [showAddCategoryModal, setShowAddCategoryModal] = useState(false);
  const showAddCategoryModalDialogRef = useDialog(!!showAddCategoryModal, () => setShowAddCategoryModal(false));
  const [showTemplateInfoModal, setShowTemplateInfoModal] = useState(false);
  const showTemplateInfoModalDialogRef = useDialog(!!showTemplateInfoModal, () => setShowTemplateInfoModal(false));
  const [showSectionManagerModal, setShowSectionManagerModal] = useState(false);
  const showSectionManagerModalDialogRef = useDialog(!!showSectionManagerModal, () => setShowSectionManagerModal(false));
  const [newSectionHeaderInput, setNewSectionHeaderInput] = useState('');
  const [editingSectionHeader, setEditingSectionHeader] = useState<{ oldName: string; newName: string } | null>(null);
  const [isSectionOpInProgress, setIsSectionOpInProgress] = useState(false);
  const [isCustomKey, setIsCustomKey] = useState(false);

  const [editingOption, setEditingOption] = useState<Partial<HTMasterOption>>({
    category: 'RMUMD',
    fieldKey: 'mfr_name',
    optionValue: '',
    manufacturer: ''
  });

  // Dynamic Field Customization & Type Conversion State
  const [customFieldSpecs, setCustomFieldSpecs] = useState<CustomFieldSpec[]>([]);
  const [showConfigureFieldModal, setShowConfigureFieldModal] = useState(false);
  const [configuringField, setConfiguringField] = useState<{
    category: HTMasterCategory;
    moduleType: string;
    sectionKey: string;
    sectionTitle: string;
    fieldKey: string;
    fieldLabel: string;
    fieldType: HTFieldType;
    unit?: string;
    placeholder?: string;
    isCustom?: boolean;
    initialChoice?: string;
    parentFieldKey?: string;
  } | null>(null);

  // Custom Target Field & Category states
  const [newTargetLabel, setNewTargetLabel] = useState('');
  const [newTargetKey, setNewTargetKey] = useState('');
  const [newTargetSection, setNewTargetSection] = useState('');
  const [newTargetType, setNewTargetType] = useState<HTFieldType>('select');
  const [newTargetChoices, setNewTargetChoices] = useState('');
  const [newTargetUnit, setNewTargetUnit] = useState('');
  const [newTargetPlaceholder, setNewTargetPlaceholder] = useState('');
  const [newTargetParentKey, setNewTargetParentKey] = useState<string | undefined>(undefined);
  const [parentFieldLabel, setParentFieldLabel] = useState<string>('');
  const [suggestedSerialNum, setSuggestedSerialNum] = useState<number>(1);
  const [newCategoryName, setNewCategoryName] = useState('');

  // Duplication State for Master Data Repeatability
  const [showDuplicateModal, setShowDuplicateModal] = useState(false);
  const [duplicatingGroup, setDuplicatingGroup] = useState<any>(null);
  const [duplicateLabel, setDuplicateLabel] = useState('');
  const [duplicateSection, setDuplicateSection] = useState('');
  const [duplicateIncludeChoices, setDuplicateIncludeChoices] = useState(true);
  const [duplicateIncludeSubQuestions, setDuplicateIncludeSubQuestions] = useState(true);
  const [isDuplicating, setIsDuplicating] = useState(false);

  // Category Dropdown State
  const [isCategoryDropdownOpen, setIsCategoryDropdownOpen] = useState(false);
  const [categorySearchQuery, setCategorySearchQuery] = useState('');
  const categoryDropdownRef = useRef<HTMLDivElement>(null);

  // Close category dropdown on click outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (categoryDropdownRef.current && !categoryDropdownRef.current.contains(event.target as Node)) {
        setIsCategoryDropdownOpen(false);
      }
    };
    if (isCategoryDropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isCategoryDropdownOpen]);

  // Viewing Choices Modal State
  const [viewingTargetKey, setViewingTargetKey] = useState<string | null>(null);
  const [quickAddValue, setQuickAddValue] = useState('');
  const [listModalSearch, setListModalSearch] = useState('');
  const [isUploadingChoiceExcel, setIsUploadingChoiceExcel] = useState(false);
  const choiceFileInputRef = useRef<HTMLInputElement>(null);

  // Inline Edit State inside Modal
  const [inlineEditingId, setInlineEditingId] = useState<string | null>(null);
  const [inlineEditingValue, setInlineEditingValue] = useState('');

  // Bulk Upload & Cell Validation States
  const [showBulkUploadModal, setShowBulkUploadModal] = useState(false);
  const showBulkUploadModalDialogRef = useDialog(!!showBulkUploadModal, () => setShowBulkUploadModal(false));
  const [showBulkPreviewModal, setShowBulkPreviewModal] = useState(false);
  const showBulkPreviewModalDialogRef = useDialog(!!showBulkPreviewModal, () => setShowBulkPreviewModal(false));
  const [bulkParsedRows, setBulkParsedRows] = useState<Array<{
    id: string;
    rowIndex: number;
    category: string;
    fieldKey: string;
    fieldLabel: string;
    optionValue: string;
    manufacturer?: string;
    status: 'valid' | 'duplicate' | 'error';
    errorMessage?: string;
    isSelected: boolean;
  }>>([]);
  const [bulkFilterStatus, setBulkFilterStatus] = useState<'all' | 'valid' | 'duplicate' | 'error'>('all');
  const [isImportingBulk, setIsImportingBulk] = useState(false);

  // Download Pre-Formatted Multi-Sheet Bulk Upload Template (.XLSX)
  const downloadBulkTemplate = async () => {
    try {
      const [ExcelJSModule, { saveAs }] = await Promise.all([
        import('exceljs'),
        import('../../utils/fileDownloader')
      ]);
      const ExcelJS = ExcelJSModule.default || ExcelJSModule;
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'Paradigm Office Admin Studio';
      workbook.created = new Date();

      // ---------------------------------------------------------
      // SHEET 1: Upload Data (Main Data Entry Sheet)
      // ---------------------------------------------------------
      const uploadSheet = workbook.addWorksheet('Upload Data', {
        views: [{ showGridLines: true, state: 'frozen', ySplit: 1 }]
      });

      uploadSheet.columns = [
        { header: 'Category', key: 'category', width: 22 },
        { header: 'Target Field Name', key: 'targetFieldName', width: 35 },
        { header: 'Dropdown Choice Value', key: 'optionValue', width: 35 },
        { header: 'Manufacturer Scope (Optional)', key: 'manufacturer', width: 30 }
      ];

      // Header Styling for Sheet 1
      const headerRow = uploadSheet.getRow(1);
      headerRow.font = { bold: true, color: { argb: 'FFFFFF' }, size: 11 };
      headerRow.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: '0F5132' } // Dark Emerald Green
      };
      headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
      headerRow.height = 28;

      // Upload Data sheet is left clean for user data entry (Instructions & Reference are in Sheet 2)

      // ---------------------------------------------------------
      // SHEET 2: Instructions & Reference (Pre-filled Guide Sheet)
      // ---------------------------------------------------------
      const refSheet = workbook.addWorksheet('Instructions & Reference', {
        views: [{ showGridLines: true }]
      });

      refSheet.columns = [
        { width: 25 },
        { width: 38 },
        { width: 50 },
        { width: 25 }
      ];

      // Banner Title
      refSheet.mergeCells('A1:D1');
      const titleCell = refSheet.getCell('A1');
      titleCell.value = 'HT MASTER DATA BULK UPLOAD INSTRUCTIONS & REFERENCE GUIDE';
      titleCell.font = { bold: true, color: { argb: 'FFFFFF' }, size: 13 };
      titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '1E293B' } };
      titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
      refSheet.getRow(1).height = 34;

      // Section 1 Header
      refSheet.mergeCells('A3:D3');
      const sec1Cell = refSheet.getCell('A3');
      sec1Cell.value = '1. HOW TO FILL THE UPLOAD DATA SHEET (COLUMN GUIDANCE)';
      sec1Cell.font = { bold: true, color: { argb: '0F5132' }, size: 11 };
      sec1Cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'D1E7DD' } };
      refSheet.getRow(3).height = 24;

      const instructions = [
        ['Column Name', 'Required?', 'Description & Rules', 'Example Values'],
        ['Category', 'YES', 'Equipment category name. Must match one of the valid categories below.', 'RMUMD, TRMaster Data, LTKMD'],
        ['Target Field Name', 'YES', 'Exact form field title for this dropdown choice. Must match valid target fields below.', 'Manufacturer Name, Capacity'],
        ['Dropdown Choice Value', 'YES', 'The actual dropdown choice option value to be added.', 'ABB, Siemens, 1000 KVA'],
        ['Manufacturer Scope', 'NO (Optional)', 'Leave blank for global choices, or type manufacturer name for vendor-specific choices.', 'ABB, Schneider, (or leave blank)']
      ];

      instructions.forEach((inst, idx) => {
        const row = refSheet.addRow(inst);
        if (idx === 0) {
          row.font = { bold: true, color: { argb: 'FFFFFF' } };
          row.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '334155' } };
        }
      });

      // Section 2 Header: Pre-filled Reference List
      refSheet.addRow([]);
      refSheet.mergeCells('A10:D10');
      const sec2Cell = refSheet.getCell('A10');
      sec2Cell.value = '2. PRE-FILLED REFERENCE LIST OF VALID CATEGORIES & TARGET FIELDS';
      sec2Cell.font = { bold: true, color: { argb: '0F5132' }, size: 11 };
      sec2Cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'D1E7DD' } };
      refSheet.getRow(10).height = 24;

      const refHeader = refSheet.addRow(['Equipment Category', 'Target Field Name', 'Description', 'Current Choice Count']);
      refHeader.font = { bold: true, color: { argb: 'FFFFFF' } };
      refHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: '334155' } };

      // Pre-fill All Available Target Fields from System Map
      categories.forEach((cat) => {
        const targets = fieldTargetsMap[cat] || INITIAL_FIELD_TARGETS_MAP[cat] || [];
        targets.forEach((t) => {
          const count = options.filter(o => o.category === cat && o.fieldKey === t.key).length;
          refSheet.addRow([cat, t.label, t.section ? `Section: ${t.section}` : `Form dropdown field for ${cat}`, `${count} existing choices`]);
        });
      });

      // Export & Trigger Browser Save
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      saveAs(blob, 'HT Master Data Template.xlsx');
      toast.success('Downloaded Multi-Sheet Excel Template (.XLSX) with Instructions!');
    } catch (err) {
      console.error('Error generating Excel template:', err);
      toast.error('Failed to generate Excel template');
    }
  };

  // Multi-Format File Parser (XLSX & CSV) & Cell Validation Engine
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    try {
      const parsedRows = [];

      if (file.name.endsWith('.xlsx') || file.name.endsWith('.xls')) {
        const buffer = await file.arrayBuffer();
        const ExcelJSModule = await import('exceljs');
        const ExcelJS = ExcelJSModule.default || ExcelJSModule;
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(buffer);
        const sheet = workbook.getWorksheet('Upload Data') || workbook.worksheets[0];

        sheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return; // Skip header
          const category = String(row.getCell(1).value || activeTab).trim();
          const rawFieldLabel = String(row.getCell(2).value || 'Manufacturer Name').trim();
          const optionValue = String(row.getCell(3).value || '').trim();
          const manufacturer = row.getCell(4).value ? String(row.getCell(4).value).trim() : undefined;

          if (!category && !rawFieldLabel && !optionValue) return;

          let fieldKey = rawFieldLabel.toLowerCase().replace(/[^a-z0-9_]/g, '_');
          const matchedTarget = (fieldTargetsMap[category as HTMasterCategory] || []).find(
            t => t.label.toLowerCase() === rawFieldLabel.toLowerCase() || t.key.toLowerCase() === rawFieldLabel.toLowerCase()
          );
          if (matchedTarget) {
            fieldKey = matchedTarget.key;
          }

          let status: 'valid' | 'duplicate' | 'error' = 'valid';
          let errorMessage: string | undefined = undefined;

          const sampleValues = ['ABB India Ltd', 'Siemens Limited', '1000 KVA', 'L&T Switchgear', '3C x 300 Sq.mm XLPE'];
          const isSampleRow = sampleValues.some(s => s.toLowerCase() === optionValue.toLowerCase());

          if (!optionValue) {
            status = 'error';
            errorMessage = 'Dropdown choice value cannot be blank';
          } else {
            const isDup = options.some(
              o => o.category === category && o.fieldKey === fieldKey && o.optionValue.toLowerCase() === optionValue.toLowerCase()
            );
            if (isDup) {
              status = 'duplicate';
              errorMessage = 'Choice already exists in DB';
            }
          }

          let isSelected = status !== 'error';
          if (isSampleRow) {
            isSelected = false; // Uncheck sample rows by default
            if (status === 'valid') {
              status = 'duplicate';
              errorMessage = 'Template Sample Row (Skipped by default)';
            }
          }

          parsedRows.push({
            id: `bulk-row-${rowNumber}-${Date.now()}`,
            rowIndex: rowNumber,
            category,
            fieldKey,
            fieldLabel: matchedTarget ? matchedTarget.label : rawFieldLabel,
            optionValue,
            manufacturer,
            status,
            errorMessage,
            isSelected
          });
        });
      } else {
        const text = await file.text();
        const lines = text.split(/\r\n|\n/).map(l => l.trim()).filter(Boolean);
        for (let i = 1; i < lines.length; i++) {
          const rawLine = lines[i];
          const matches = rawLine.match(/(?:^|,)(?:"([^"]*)"|([^,]*))/g);
          if (!matches) continue;

          const cols = matches.map(m => {
            let val = m.replace(/^,/, '').trim();
            if (val.startsWith('"') && val.endsWith('"')) {
              val = val.slice(1, -1).replace(/""/g, '"');
            }
            return val;
          });

          const category = cols[0] || activeTab;
          const rawFieldLabel = cols[1] || 'Manufacturer Name';
          const optionValue = cols[2] || '';
          const manufacturer = cols[3] || undefined;

          let fieldKey = rawFieldLabel.toLowerCase().replace(/[^a-z0-9_]/g, '_');
          const matchedTarget = (fieldTargetsMap[category as HTMasterCategory] || []).find(
            t => t.label.toLowerCase() === rawFieldLabel.toLowerCase() || t.key.toLowerCase() === rawFieldLabel.toLowerCase()
          );
          if (matchedTarget) {
            fieldKey = matchedTarget.key;
          }

          let status: 'valid' | 'duplicate' | 'error' = 'valid';
          let errorMessage: string | undefined = undefined;

          const sampleValues = ['ABB India Ltd', 'Siemens Limited', '1000 KVA', 'L&T Switchgear', '3C x 300 Sq.mm XLPE'];
          const isSampleRow = sampleValues.some(s => s.toLowerCase() === optionValue.trim().toLowerCase());

          if (!optionValue.trim()) {
            status = 'error';
            errorMessage = 'Dropdown choice value cannot be blank';
          } else {
            const isDup = options.some(
              o => o.category === category && o.fieldKey === fieldKey && o.optionValue.toLowerCase() === optionValue.trim().toLowerCase()
            );
            if (isDup) {
              status = 'duplicate';
              errorMessage = 'Choice already exists in DB';
            }
          }

          let isSelected = status !== 'error';
          if (isSampleRow) {
            isSelected = false; // Uncheck sample rows by default
            if (status === 'valid') {
              status = 'duplicate';
              errorMessage = 'Template Sample Row (Skipped by default)';
            }
          }

          parsedRows.push({
            id: `bulk-row-${i}-${Date.now()}`,
            rowIndex: i + 1,
            category: category.trim(),
            fieldKey,
            fieldLabel: matchedTarget ? matchedTarget.label : rawFieldLabel.trim(),
            optionValue: optionValue.trim(),
            manufacturer: manufacturer ? manufacturer.trim() : undefined,
            status,
            errorMessage,
            isSelected
          });
        }
      }

      if (parsedRows.length === 0) {
        toast.error('No valid rows parsed from file');
        return;
      }

      setBulkParsedRows(parsedRows);
      setShowBulkUploadModal(false);
      setShowBulkPreviewModal(true);
      toast.success(`Parsed ${parsedRows.length} rows. Please review before importing.`);
    } catch (err) {
      console.error('Error reading upload file:', err);
      toast.error('Error reading upload file');
    }
  };

  // Execute Approved Batch Import
  const handleApproveBulkImport = async () => {
    const selectedRows = bulkParsedRows.filter(r => r.isSelected && r.status !== 'error');
    if (selectedRows.length === 0) {
      toast.error('No valid rows selected for import');
      return;
    }

    setIsImportingBulk(true);
    let count = 0;
    try {
      for (const row of selectedRows) {
        await htYardMasterDataService.saveMasterOption({
          category: row.category as HTMasterCategory,
          fieldKey: row.fieldKey,
          optionValue: row.optionValue,
          manufacturer: row.manufacturer,
          isActive: true
        });
        count++;
      }
      toast.success(`Successfully imported ${count} master options!`);
      setShowBulkPreviewModal(false);
      setBulkParsedRows([]);
      const updatedData = await htYardMasterDataService.getMasterOptions(activeTab);
      setOptions(updatedData);
    } catch (err) {
      toast.error('Failed during bulk import execution');
    } finally {
      setIsImportingBulk(false);
    }
  };

  // Dynamic Categories State
  const defaultCategories: HTMasterCategory[] = ['RMUMD', 'TRMaster Data', 'LTKMD', 'Cable Details', 'HTYardCommon', 'VCB', 'Switchgear', 'HT_Panel', 'Meter_Cubicle', 'CSS'];
  const [categories, setCategories] = useState<HTMasterCategory[]>(() => {
    try {
      const saved = localStorage.getItem('ht_custom_categories');
      if (saved) {
        const parsed = JSON.parse(saved);
        return Array.from(new Set([...defaultCategories, ...parsed]));
      }
    } catch (err) {
      console.debug('Failed to parse ht_custom_categories', err);
    }
    return defaultCategories;
  });

  useEffect(() => {
    setSearchQuery('');
    setSelectedSection('All');
    setSelectedFieldKey('All');
    loadOptions();
    loadCustomSpecs();

    const handleSpecUpdate = () => {
      loadCustomSpecs();
      loadOptions(true);
    };
    window.addEventListener('ht_field_specs_updated', handleSpecUpdate);
    return () => window.removeEventListener('ht_field_specs_updated', handleSpecUpdate);
  }, [activeTab]);

  // Capture current scroll positions across layout containers
  const captureScrollPosition = () => {
    const mainEl = (document.querySelector('main.overflow-y-auto') || document.querySelector('main')) as HTMLElement | null;
    const mainScrollTop = mainEl ? mainEl.scrollTop : 0;
    const windowScrollTop = window.pageYOffset || document.documentElement.scrollTop || document.body.scrollTop || 0;
    return { mainScrollTop, windowScrollTop };
  };

  // Restore scroll positions accurately and ensure target card stays in view
  const restoreScrollPosition = (
    pos: { mainScrollTop: number; windowScrollTop: number },
    targetElementId?: string
  ) => {
    const apply = () => {
      const mainEl = (document.querySelector('main.overflow-y-auto') || document.querySelector('main')) as HTMLElement | null;
      if (mainEl && pos.mainScrollTop > 0) {
        mainEl.scrollTop = pos.mainScrollTop;
      }
      if (pos.windowScrollTop > 0) {
        window.scrollTo({ top: pos.windowScrollTop, behavior: 'instant' as ScrollBehavior });
      }

      if (targetElementId) {
        const el = document.getElementById(targetElementId);
        if (el) {
          const rect = el.getBoundingClientRect();
          const isInView = rect.top >= 80 && rect.bottom <= (window.innerHeight || document.documentElement.clientHeight);
          if (!isInView) {
            el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        }
      }
    };

    apply();
    requestAnimationFrame(apply);
    setTimeout(apply, 40);
    setTimeout(apply, 120);
    setTimeout(apply, 250);
    setTimeout(apply, 450);
  };

  const loadCustomSpecs = async () => {
    try {
      const specs = await htYardFieldSpecService.getCustomFieldSpecs(activeTab);
      setCustomFieldSpecs(specs);
    } catch (e) {
      console.warn('Failed to load custom field specs', e);
    }
  };

  const loadOptions = async (silent = false) => {
    if (!silent && options.length === 0) {
      setLoading(true);
    }
    try {
      const data = await htYardMasterDataService.getMasterOptions(activeTab);
      setOptions(data);

      if (data && data.length > 0) {
        setFieldTargetsMap(prev => {
          const currentList = prev[activeTab] || [];
          const existingKeys = new Set(currentList.map(t => t.key));
          const newTargets: HTFieldTarget[] = [];

          data.forEach(opt => {
            if (opt.fieldKey && opt.fieldKey !== 'generic' && !existingKeys.has(opt.fieldKey)) {
              existingKeys.add(opt.fieldKey);
              const formattedLabel = opt.fieldKey
                .split('_')
                .map(word => word.charAt(0).toUpperCase() + word.slice(1))
                .join(' ');
              newTargets.push({ key: opt.fieldKey, label: formattedLabel, section: opt.section });
            }
          });

          if (newTargets.length > 0) {
            const updated = {
              ...prev,
              [activeTab]: [...currentList, ...newTargets]
            };
            try {
              localStorage.setItem('ht_custom_field_targets', JSON.stringify(updated));
            } catch (err) {
              console.debug('Failed to save ht_custom_field_targets', err);
            }
            return updated;
          }
          return prev;
        });
      }
    } catch (error) {
      toast.error('Failed to load master options');
    } finally {
      setLoading(false);
    }
  };

  const logMasterDataActivity = (actionType: 'CREATE' | 'EDIT' | 'DELETE', target: string, details: string) => {
    try {
      const newLog = {
        id: `log-md-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        timestamp: new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true }) + ', ' + new Date().toLocaleDateString('en-US', { day: '2-digit', month: 'short', year: 'numeric' }),
        userName: currentUser?.name || 'Sudhan M',
        userRole: currentUser?.role || 'Admin',
        actionType,
        target,
        details,
        moduleType: 'MASTER_DATA',
        siteName: 'HT Master Data'
      };
      const raw = localStorage.getItem('paradigm_master_data_audit_logs');
      const existing = raw ? JSON.parse(raw) : [];
      localStorage.setItem('paradigm_master_data_audit_logs', JSON.stringify([newLog, ...existing]));
    } catch (e) {
      console.warn('[HTMasterDataAdmin] Failed to save log entry:', e);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingOption.optionValue?.trim()) {
      toast.error('Option value is required');
      return;
    }

    const scrollPos = captureScrollPosition();
    const fieldKey = editingOption.fieldKey;

    try {
      await htYardMasterDataService.saveMasterOption({
        ...editingOption,
        category: activeTab
      });
      logMasterDataActivity('CREATE', editingOption.optionValue.trim(), `Added choice "${editingOption.optionValue.trim()}" for field "${editingOption.fieldKey}" in category "${activeTab}"`);
      toast.success('Option saved successfully');
      setShowAddModal(false);
      await loadOptions(true);
      restoreScrollPosition(scrollPos, fieldKey ? `field-card-${fieldKey}` : undefined);
    } catch (error) {
      toast.error('Failed to save option');
    }
  };

  const handleQuickAddChoice = async (fieldKey: string) => {
    if (!quickAddValue.trim()) return;
    const scrollPos = captureScrollPosition();
    try {
      await htYardMasterDataService.saveMasterOption({
        category: activeTab,
        fieldKey: fieldKey,
        optionValue: quickAddValue.trim()
      });
      logMasterDataActivity('CREATE', quickAddValue.trim(), `Added choice "${quickAddValue.trim()}" for field "${fieldKey}" in category "${activeTab}"`);
      toast.success(`Added "${quickAddValue.trim()}"`);
      setQuickAddValue('');
      await loadOptions(true);
      restoreScrollPosition(scrollPos, `field-card-${fieldKey}`);
    } catch (error) {
      toast.error('Failed to add option choice');
    }
  };

  const handleDownloadChoiceTemplate = async (group: { label: string; fieldKey: string; category: string }) => {
    try {
      const [ExcelJSModule, { saveAs }] = await Promise.all([
        import('exceljs'),
        import('../../utils/fileDownloader')
      ]);
      const ExcelJS = ExcelJSModule.default || ExcelJSModule;
      const workbook = new ExcelJS.Workbook();
      workbook.creator = 'Paradigm Office Admin Studio';
      workbook.created = new Date();

      const sheet = workbook.addWorksheet('Choices', {
        views: [{ showGridLines: true, state: 'frozen', ySplit: 1 }]
      });

      sheet.columns = [
        { header: 'Choice Value (Required)', key: 'choice', width: 45 },
        { header: 'Manufacturer / Scope (Optional)', key: 'manufacturer', width: 35 }
      ];

      const headerRow = sheet.getRow(1);
      headerRow.font = { bold: true, color: { argb: 'FFFFFF' }, size: 11 };
      headerRow.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: '0F5132' } // Emerald green
      };
      headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
      headerRow.height = 28;

      sheet.addRow({
        choice: 'Sample Choice 1 (e.g. 400 Sq.mm)',
        manufacturer: 'Optional Brand'
      });
      sheet.addRow({
        choice: 'Sample Choice 2 (e.g. 300 Sq.mm)',
        manufacturer: ''
      });

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const cleanFileName = group.label.replace(/[^a-zA-Z0-9_-]/g, '_');
      saveAs(blob, `${cleanFileName}_Choices_Template.xlsx`);
      toast.success('Template downloaded! Fill in your choices and click Upload Excel.');
    } catch (err) {
      console.error('Failed to download choice template:', err);
      toast.error('Failed to generate template');
    }
  };

  const handleUploadChoiceExcel = async (e: React.ChangeEvent<HTMLInputElement>, group: { label: string; fieldKey: string; category: string }) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setIsUploadingChoiceExcel(true);
    const scrollPos = captureScrollPosition();
    try {
      const parsedChoices: Array<{ value: string; manufacturer?: string }> = [];

      if (file.name.endsWith('.xlsx') || file.name.endsWith('.xls')) {
        const buffer = await file.arrayBuffer();
        const ExcelJSModule = await import('exceljs');
        const ExcelJS = ExcelJSModule.default || ExcelJSModule;
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(buffer);
        const sheet = workbook.worksheets[0];

        sheet.eachRow((row, rowNumber) => {
          if (rowNumber === 1) return; // Skip header row
          // Cell 1: Choice Value, Cell 2: Manufacturer (optional)
          const cell1 = row.getCell(1).value;
          const cell2 = row.getCell(2).value;

          const choiceVal = cell1 !== null && cell1 !== undefined ? String(cell1).trim() : '';
          const mfrVal = cell2 !== null && cell2 !== undefined ? String(cell2).trim() : undefined;

          // Skip sample guidance rows if present
          if (choiceVal.toLowerCase().startsWith('sample choice')) return;

          if (choiceVal) {
            parsedChoices.push({ value: choiceVal, manufacturer: mfrVal });
          }
        });
      } else {
        // Fallback for .csv or .txt files
        const text = await file.text();
        const lines = text.split(/\r\n|\n/).map(l => l.trim()).filter(Boolean);
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (i === 0 && (line.toLowerCase().includes('choice') || line.toLowerCase().includes('value') || line.toLowerCase().includes('option'))) {
            continue; // Skip header
          }
          const parts = line.split(',');
          const choiceVal = parts[0]?.replace(/^["']|["']$/g, '').trim();
          const mfrVal = parts[1]?.replace(/^["']|["']$/g, '').trim();
          if (choiceVal && !choiceVal.toLowerCase().startsWith('sample choice')) {
            parsedChoices.push({ value: choiceVal, manufacturer: mfrVal });
          }
        }
      }

      if (parsedChoices.length === 0) {
        toast.error('No valid choice values found in the uploaded file');
        return;
      }

      // Filter out duplicates that already exist in DB for this field
      const existingValues = new Set(
        options
          .filter(o => o.category === group.category && o.fieldKey === group.fieldKey)
          .map(o => o.optionValue.toLowerCase().trim())
      );

      // Also deduplicate within the uploaded file itself
      const seenInFile = new Set<string>();
      const toInsert: Array<{ value: string; manufacturer?: string }> = [];
      let duplicateCount = 0;

      for (const item of parsedChoices) {
        const lower = item.value.toLowerCase();
        if (existingValues.has(lower) || seenInFile.has(lower)) {
          duplicateCount++;
        } else {
          seenInFile.add(lower);
          toInsert.push(item);
        }
      }

      if (toInsert.length === 0) {
        toast.error(`All ${parsedChoices.length} choices from file already exist in the list!`);
        return;
      }

      // Batch save into database / service
      for (const item of toInsert) {
        await htYardMasterDataService.saveMasterOption({
          category: group.category as any,
          fieldKey: group.fieldKey,
          optionValue: item.value,
          manufacturer: item.manufacturer,
          isActive: true
        });
      }

      logMasterDataActivity(
        'CREATE',
        group.label,
        `Bulk uploaded ${toInsert.length} choices from Excel sheet into "${group.label}" (${group.fieldKey})`
      );

      toast.success(
        `Successfully imported ${toInsert.length} choices!${duplicateCount > 0 ? ` (${duplicateCount} duplicate(s) skipped)` : ''}`
      );

      await loadOptions(true);
      restoreScrollPosition(scrollPos, `field-card-${group.fieldKey}`);
    } catch (err) {
      console.error('Failed to import choices from Excel:', err);
      toast.error('Failed to process Excel file. Please ensure it is a valid .xlsx or .csv');
    } finally {
      setIsUploadingChoiceExcel(false);
      if (choiceFileInputRef.current) {
        choiceFileInputRef.current.value = '';
      }
    }
  };

  const handleInlineSave = async (item: HTMasterOption) => {
    if (!inlineEditingValue.trim()) return;
    const scrollPos = captureScrollPosition();
    try {
      await htYardMasterDataService.saveMasterOption({
        ...item,
        optionValue: inlineEditingValue.trim()
      });
      logMasterDataActivity('EDIT', inlineEditingValue.trim(), `Updated choice value from "${item.optionValue}" to "${inlineEditingValue.trim()}" in category "${activeTab}"`);
      toast.success('Choice updated');
      setInlineEditingId(null);
      await loadOptions(true);
      restoreScrollPosition(scrollPos, `field-card-${item.fieldKey}`);
    } catch (error) {
      toast.error('Failed to update choice');
    }
  };

  const handleCreateCategory = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCategoryName.trim()) {
      toast.error('Category name is required');
      return;
    }
    const catName = newCategoryName.trim();
    if (categories.includes(catName)) {
      toast.error('Category already exists');
      return;
    }
    const updated = [...categories, catName];
    setCategories(updated);
    try {
      const customOnly = updated.filter(c => !defaultCategories.includes(c));
      localStorage.setItem('ht_custom_categories', JSON.stringify(customOnly));
    } catch (err) {
      console.debug('Failed to save ht_custom_categories', err);
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('ht_categories_updated', { detail: { category: catName } }));
      window.dispatchEvent(new CustomEvent('ht_field_specs_updated', { detail: { category: catName } }));
    }

    logMasterDataActivity('CREATE', catName, `Created new Master Data Category "${catName}"`);
    setActiveTab(catName);
    toast.success(`Category "${catName}" created!`);
    setShowAddCategoryModal(false);
    setNewCategoryName('');

    // Automatically prompt to add the first target field for this category
    handleOpenAddQuestionModal();
  };

  const promptDeleteCategory = (catName: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setDeletePasswordModal({
      isOpen: true,
      type: 'CATEGORY',
      targetName: catName,
      passwordInput: '',
      isVerifying: false
    });
  };

  const promptDeleteOption = (id: string, optionValue: string) => {
    setDeletePasswordModal({
      isOpen: true,
      type: 'OPTION',
      targetName: optionValue,
      targetId: id,
      passwordInput: '',
      isVerifying: false
    });
  };

  const promptDeleteField = (fieldKey: string, fieldLabel: string, sectionTitle?: string) => {
    setDeletePasswordModal({
      isOpen: true,
      type: 'FIELD',
      targetName: fieldLabel,
      targetId: fieldKey,
      passwordInput: '',
      isVerifying: false
    });
  };

  const handleOpenAddQuestionModal = (parentKey?: string, parentLabel?: string, parentSection?: string) => {
    let nextNum = 1;
    let targetSection = parentSection;

    if (parentKey) {
      // Follow-up sub-question under parent
      const parentGroup = allGroupedFields.find(g => g.fieldKey === parentKey);
      if (parentGroup) {
        if (!targetSection) {
          targetSection = parentGroup.section;
        }
        const existingSubs = parentGroup.subQuestions || [];
        const existingNums = existingSubs.map(s => {
          const m = (s.label || '').trim().match(/^(\d+)[.)\-\s]/);
          return m ? parseInt(m[1], 10) : 0;
        }).filter(n => n > 0);
        nextNum = existingNums.length > 0 ? Math.max(...existingNums) + 1 : (existingSubs.length + 1);
      }
    } else {
      // Main root question
      const sec = targetSection || (selectedSection !== 'All' ? selectedSection : availableSections[0]) || 'Stage 1: Yard Infrastructure & Environment';
      targetSection = sec;
      const rootQuestions = allGroupedFields.filter(g => !g.parentFieldKey && (!sec || sec === 'All' || g.section === sec));
      const existingNums = rootQuestions.map(g => {
        const m = (g.label || '').trim().match(/^(\d+)[.)\-\s]/);
        return m ? parseInt(m[1], 10) : 0;
      }).filter(n => n > 0);
      nextNum = existingNums.length > 0 ? Math.max(...existingNums) + 1 : (rootQuestions.length + 1);
    }

    setSuggestedSerialNum(nextNum);
    setNewTargetLabel(`${nextNum}. `);
    setNewTargetKey('');
    const defaultSec = targetSection || (selectedSection !== 'All' ? selectedSection : availableSections[0]) || 'Stage 1: Yard Infrastructure & Environment';
    setNewTargetSection(defaultSec);
    setNewTargetChoices('');
    setNewTargetUnit('');
    setNewTargetPlaceholder('');
    setNewTargetType('select');
    setNewTargetParentKey(parentKey);
    setParentFieldLabel(parentLabel || '');
    setShowAddTargetModal(true);
  };

  const handleCloseAddTargetModal = () => {
    setShowAddTargetModal(false);
    setNewTargetParentKey(undefined);
    setParentFieldLabel('');
    setNewTargetLabel('');
    setNewTargetKey('');
    setNewTargetSection('');
    setNewTargetChoices('');
    setNewTargetUnit('');
    setNewTargetPlaceholder('');
    setNewTargetType('select');
  };

  const handleCreateNewTargetField = async (e: React.FormEvent) => {
    e.preventDefault();
    let finalLabel = newTargetLabel.trim();
    if (!finalLabel) {
      toast.error('Question name is required');
      return;
    }

    // Auto-assign serial number if the user didn't type one or cleared it
    if (!/^\s*\d+[.)\-\s]/.test(finalLabel)) {
      finalLabel = `${suggestedSerialNum}. ${finalLabel}`;
    }

    const scrollPos = captureScrollPosition();
    const parentKey = newTargetParentKey;
    const defaultSec = (selectedSection !== 'All' ? selectedSection : availableSections[0]) || 'Stage 1: Yard Infrastructure & Environment';
    const sectionTitle = newTargetSection.trim() || defaultSec;
    const sectionKey = sectionTitle.toLowerCase().replace(/[^a-z0-9]/g, '_');
    const moduleType = CATEGORY_TO_MODULE_MAP[activeTab] || 'HT_Yard_Common';

    // Auto-generate clean, unique key from question name (strip leading numbers)
    const cleanLabelForSlug = finalLabel.replace(/^\s*\d+[.)\-\s]+/, '').trim() || finalLabel;
    const baseCleanKey = cleanLabelForSlug.toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') || 'question';
    const uniqueSuffix = `${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 6)}`;

    // Gather all existing keys in the active category to guarantee 100% no-collision and unlimited addition
    const existingKeys = new Set<string>();
    (fieldTargetsMap[activeTab] || []).forEach(t => existingKeys.add(t.key.toLowerCase()));
    customFieldSpecs.forEach(cs => existingKeys.add(cs.fieldKey.toLowerCase()));
    allGroupedFields.forEach(g => {
      existingKeys.add(g.fieldKey.toLowerCase());
      (g.subQuestions || []).forEach(sub => existingKeys.add(sub.fieldKey.toLowerCase()));
    });

    let cleanKey = '';
    if (newTargetParentKey) {
      // It's a follow-up sub-question: ALWAYS prefix with sub_ and NEVER allow matching parentKey or existing question
      cleanKey = `sub_${baseCleanKey}_${uniqueSuffix}`;
    } else {
      const requested = newTargetKey.trim().toLowerCase().replace(/[^a-z0-9_]/g, '_');
      if (requested && !existingKeys.has(requested)) {
        cleanKey = requested;
      } else {
        cleanKey = `custom_${baseCleanKey}_${uniqueSuffix}`;
      }
    }

    // Absolutely guarantee no collision with ANY existing key or parentKey
    while (existingKeys.has(cleanKey.toLowerCase()) || (newTargetParentKey && cleanKey.toLowerCase() === newTargetParentKey.toLowerCase())) {
      cleanKey = `${cleanKey}_${Math.random().toString(36).substring(2, 6)}`;
    }

    try {
      // 1. Save Field Spec to htYardFieldSpecService
      const newSpec: CustomFieldSpec = {
        category: activeTab,
        moduleType: moduleType,
        sectionKey: sectionKey,
        sectionTitle: sectionTitle,
        fieldKey: cleanKey,
        fieldLabel: finalLabel,
        fieldType: newTargetType,
        unit: newTargetUnit.trim() || undefined,
        placeholder: newTargetPlaceholder.trim() || undefined,
        optionsCategory: activeTab,
        optionsFieldKey: cleanKey,
        parentFieldKey: newTargetParentKey,
        displayOrder: suggestedSerialNum,
        isCustom: true,
        isActive: true
      };

      await htYardFieldSpecService.saveFieldSpec(newSpec);

      // 2. If dropdown and initial choices provided, save them
      if (newTargetChoices.trim() && (newTargetType === 'select' || newTargetType === 'searchable_select')) {
        const choices = newTargetChoices.split(/[,\n]/).map(c => c.trim()).filter(Boolean);
        for (const choice of choices) {
          await htYardMasterDataService.saveMasterOption({
            category: activeTab,
            fieldKey: cleanKey,
            optionValue: choice,
            isActive: true
          });
        }
      }

      setFieldTargetsMap(prev => {
        const currentList = prev[activeTab] || [];
        // When creating, ALWAYS append the new question/sub-question, NEVER overwrite an existing parent!
        const updatedList = [
          ...currentList.filter(t => t.key !== cleanKey),
          { key: cleanKey, label: finalLabel, section: sectionTitle, parentFieldKey: newTargetParentKey }
        ];

        const updated = {
          ...prev,
          [activeTab]: updatedList
        };
        try {
          localStorage.setItem('ht_custom_field_targets', JSON.stringify(updated));
        } catch (err) {
          console.debug('Failed to save ht_custom_field_targets', err);
        }
        return updated;
      });

      logMasterDataActivity('CREATE', finalLabel, `Created new target field "${finalLabel}" (${cleanKey}) [Type: ${newTargetType}] in section "${sectionTitle}" for category "${activeTab}"`);
      toast.success(newTargetParentKey ? `Follow-up question "${finalLabel}" added inside card!` : `Question "${finalLabel}" created!`);
      handleCloseAddTargetModal();

      // Keep target card or parent expanded so it remains visible
      if (parentKey) {
        setExpandedKeys(prev => ({ ...prev, [parentKey]: true }));
      } else {
        setExpandedKeys(prev => ({ ...prev, [cleanKey]: true }));
      }

      await loadCustomSpecs();
      await loadOptions(true);

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ht_field_specs_updated', { detail: { category: activeTab } }));
      }

      const targetId = parentKey ? `sub-field-card-${cleanKey}` : `field-card-${cleanKey}`;
      restoreScrollPosition(scrollPos, targetId);
    } catch (err) {
      toast.error('Failed to create field');
    }
  };

  const handleOpenDuplicateModal = (group: any) => {
    setDuplicatingGroup(group);
    // Calculate smart next label: e.g. "Fire Extinguisher 1 Details" -> "Fire Extinguisher 2 Details"
    const nextLabel = (() => {
      const match = group.label.match(/^(.*?)(\d+)(\s*.*)$/);
      if (match) {
        const prefix = match[1];
        const num = parseInt(match[2], 10) + 1;
        const suffix = match[3];
        return `${prefix}${num}${suffix}`;
      }
      return `${group.label} (Unit 2)`;
    })();
    setDuplicateLabel(nextLabel);
    setDuplicateSection(group.section || (availableSections[0] || 'Stage 1: Yard Infrastructure & Environment'));
    setDuplicateIncludeChoices(true);
    setDuplicateIncludeSubQuestions(true);
    setShowDuplicateModal(true);
  };

  const handleConfirmDuplicate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!duplicatingGroup || !duplicateLabel.trim()) return;
    const scrollPos = captureScrollPosition();
    setIsDuplicating(true);
    try {
      const label = duplicateLabel.trim();
      const sectionTitle = duplicateSection.trim() || duplicatingGroup.section || (availableSections[0] || 'Equipment Details');
      const sectionKey = sectionTitle.toLowerCase().replace(/[^a-z0-9]/g, '_');
      const moduleType = CATEGORY_TO_MODULE_MAP[activeTab] || 'HT_Yard_Common';
      const timestamp = Date.now().toString().slice(-4);
      const cleanBase = label.toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') || 'field';
      const newFieldKey = `custom_${cleanBase}_${timestamp}`;

      // 1. Save main field spec
      const newSpec: CustomFieldSpec = {
        category: activeTab,
        moduleType: moduleType,
        sectionKey: sectionKey,
        sectionTitle: sectionTitle,
        fieldKey: newFieldKey,
        fieldLabel: label,
        fieldType: duplicatingGroup.fieldType,
        unit: duplicatingGroup.unit,
        placeholder: duplicatingGroup.placeholder,
        optionsCategory: activeTab,
        optionsFieldKey: newFieldKey,
        isCustom: true,
        isActive: true
      };
      await htYardFieldSpecService.saveFieldSpec(newSpec);

      // 2. Clone choices if requested
      if (duplicateIncludeChoices && duplicatingGroup.items && duplicatingGroup.items.length > 0) {
        for (const item of duplicatingGroup.items) {
          await htYardMasterDataService.saveMasterOption({
            category: activeTab,
            fieldKey: newFieldKey,
            optionValue: item.optionValue,
            manufacturer: item.manufacturer,
            isActive: true
          });
        }
      }

      // 3. Clone all follow-up sub-questions if requested
      if (duplicateIncludeSubQuestions && duplicatingGroup.subQuestions && duplicatingGroup.subQuestions.length > 0) {
        for (const sub of duplicatingGroup.subQuestions) {
          const subTimestamp = Date.now().toString().slice(-4) + Math.random().toString(36).substring(2, 5);
          const cleanSubBase = sub.label.toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '') || 'sub';
          const newSubKey = `sub_${cleanSubBase}_${subTimestamp}`;

          const subSpec: CustomFieldSpec = {
            category: activeTab,
            moduleType: moduleType,
            sectionKey: sectionKey,
            sectionTitle: sectionTitle,
            fieldKey: newSubKey,
            fieldLabel: sub.label,
            fieldType: sub.fieldType,
            unit: sub.unit,
            placeholder: sub.placeholder,
            optionsCategory: activeTab,
            optionsFieldKey: newSubKey,
            parentFieldKey: newFieldKey,
            isCustom: true,
            isActive: true
          };
          await htYardFieldSpecService.saveFieldSpec(subSpec);

          // Clone sub-question choices if any
          if (duplicateIncludeChoices && sub.items && sub.items.length > 0) {
            for (const subItem of sub.items) {
              await htYardMasterDataService.saveMasterOption({
                category: activeTab,
                fieldKey: newSubKey,
                optionValue: subItem.optionValue,
                manufacturer: subItem.manufacturer,
                isActive: true
              });
            }
          }
        }
      }

      logMasterDataActivity('CREATE', label, `Duplicated question "${duplicatingGroup.label}" as "${label}" (${newFieldKey}) with ${(duplicatingGroup.items || []).length} choices and ${(duplicatingGroup.subQuestions || []).length} sub-questions`);
      toast.success(`Duplicated "${duplicatingGroup.label}" as "${label}"!`);
      setShowDuplicateModal(false);
      setDuplicatingGroup(null);

      setExpandedKeys(prev => ({ ...prev, [newFieldKey]: true }));

      await loadCustomSpecs();
      await loadOptions(true);

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('ht_field_specs_updated', { detail: { category: activeTab } }));
      }

      restoreScrollPosition(scrollPos, `field-card-${newFieldKey}`);
    } catch (err) {
      toast.error('Failed to duplicate question');
    } finally {
      setIsDuplicating(false);
    }
  };

  const handleSaveFieldConfiguration = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!configuringField) return;

    const scrollPos = captureScrollPosition();
    const targetKey = configuringField.fieldKey;
    const parentKey = configuringField.parentFieldKey;

    try {
      const sectionTitle = configuringField.sectionTitle || 'Equipment Details';
      const sectionKey = sectionTitle.toLowerCase().replace(/[^a-z0-9]/g, '_');
      const updatedSpec: CustomFieldSpec = {
        category: configuringField.category,
        moduleType: configuringField.moduleType || CATEGORY_TO_MODULE_MAP[configuringField.category] || 'RMU',
        sectionKey: sectionKey,
        sectionTitle: sectionTitle,
        fieldKey: configuringField.fieldKey,
        fieldLabel: configuringField.fieldLabel,
        fieldType: configuringField.fieldType,
        unit: configuringField.unit || undefined,
        placeholder: configuringField.placeholder || undefined,
        optionsCategory: configuringField.category,
        optionsFieldKey: configuringField.fieldKey,
        parentFieldKey: configuringField.parentFieldKey || undefined,
        isCustom: true,
        isActive: true
      };

      await htYardFieldSpecService.saveFieldSpec(updatedSpec);

      // Also update fieldTargetsMap for responsive label and section change
      setFieldTargetsMap(prev => {
        const currentList = prev[configuringField.category] || [];
        const exists = currentList.some(t => t.key === configuringField.fieldKey);
        const updatedList = exists
          ? currentList.map(t => t.key === configuringField.fieldKey ? { 
              ...t, 
              label: configuringField.fieldLabel, 
              section: sectionTitle,
              parentFieldKey: configuringField.parentFieldKey !== undefined ? configuringField.parentFieldKey : t.parentFieldKey
            } : t)
          : [...currentList, { 
              key: configuringField.fieldKey, 
              label: configuringField.fieldLabel, 
              section: sectionTitle,
              parentFieldKey: configuringField.parentFieldKey
            }];
        const updated = {
          ...prev,
          [configuringField.category]: updatedList
        };
        try {
          localStorage.setItem('ht_custom_field_targets', JSON.stringify(updated));
        } catch (err) {
          console.debug('Failed to save ht_custom_field_targets', err);
        }
        return updated;
      });

      // If initial choice added during dropdown conversion
      if (configuringField.initialChoice?.trim() && (configuringField.fieldType === 'select' || configuringField.fieldType === 'searchable_select')) {
        const choices = configuringField.initialChoice.split(',').map(c => c.trim()).filter(Boolean);
        for (const choice of choices) {
          await htYardMasterDataService.saveMasterOption({
            category: configuringField.category,
            fieldKey: configuringField.fieldKey,
            optionValue: choice,
            isActive: true
          });
        }
      }

      logMasterDataActivity('EDIT', configuringField.fieldLabel, `Updated Field "${configuringField.fieldLabel}" [Type: ${configuringField.fieldType}, Section: ${sectionTitle}] for category "${configuringField.category}"`);
      toast.success(`Updated field "${configuringField.fieldLabel}"!`);
      setShowConfigureFieldModal(false);
      setConfiguringField(null);

      // Keep parent accordion open if sub-question, or keep this question open if main
      if (parentKey) {
        setExpandedKeys(prev => ({ ...prev, [parentKey]: true }));
      } else {
        setExpandedKeys(prev => ({ ...prev, [targetKey]: true }));
      }

      await loadCustomSpecs();
      await loadOptions(true);

      const targetId = parentKey ? `sub-field-card-${targetKey}` : `field-card-${targetKey}`;
      restoreScrollPosition(scrollPos, targetId);
    } catch (err) {
      toast.error('Failed to save field configuration');
    }
  };

  const handleDelete = (id: string) => {
    const opt = options.find(o => o.id === id);
    promptDeleteOption(id, opt?.optionValue || 'Option');
  };

  const handleConfirmPasswordDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deletePasswordModal.passwordInput.trim()) {
      toast.error('Password is required');
      return;
    }

    setDeletePasswordModal(prev => ({ ...prev, isVerifying: true }));
    try {
      const email = currentUser?.email;
      const inputPass = deletePasswordModal.passwordInput.trim();
      let verified = false;

      // Strategy 1: Check Database User Passcode (matches user's active passcode/PIN in database)
      if (currentUser?.id) {
        try {
          const dbPasscode = await api.getUserPasscode(currentUser.id);
          if (dbPasscode && dbPasscode === inputPass) {
            verified = true;
          }
        } catch {
          // ignore error and proceed
        }
      }

      // Strategy 2: Check current user in-memory profile passcode
      if (!verified && currentUser?.passcode && currentUser.passcode === inputPass) {
        verified = true;
      }

      // Strategy 3: Try loginWithPasscode (handles 4-digit 'PAR_xxxx' and normal passwords)
      if (!verified && email && loginWithPasscode) {
        try {
          const res = await loginWithPasscode(email, inputPass, true);
          if (!res.error) {
            verified = true;
          }
        } catch {
          // ignore
        }
      }

      // Strategy 4: Direct Supabase auth sign-in with raw password
      if (!verified && email) {
        try {
          const { error } = await supabase.auth.signInWithPassword({
            email: email,
            password: inputPass
          });
          if (!error) {
            verified = true;
          }
        } catch {
          // ignore
        }
      }

      // Strategy 5: If 4-digit numeric passcode, try 'PAR_' prefix with Supabase auth
      if (!verified && email && /^\d{4}$/.test(inputPass)) {
        try {
          const { error } = await supabase.auth.signInWithPassword({
            email: email,
            password: `PAR_${inputPass}`
          });
          if (!error) {
            verified = true;
          }
        } catch {
          // ignore
        }
      }

      if (!verified) {
        toast.error('Incorrect password! Verification failed.');
        setDeletePasswordModal(prev => ({ ...prev, isVerifying: false }));
        return;
      }

      // Password matched! Execute actual deletion
      if (deletePasswordModal.type === 'CATEGORY') {
        const catName = deletePasswordModal.targetName;
        const categoryOptions = await htYardMasterDataService.getMasterOptions(catName);
        for (const opt of categoryOptions) {
          await htYardMasterDataService.deleteMasterOption(opt.id, catName, opt.optionValue, opt.fieldKey);
        }
        const updated = categories.filter(c => c !== catName);
        setCategories(updated);
        const customOnly = updated.filter(c => !defaultCategories.includes(c));
        try {
          localStorage.setItem('ht_custom_categories', JSON.stringify(customOnly));
        } catch (err) {
          console.debug('Failed to save ht_custom_categories', err);
        }
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('ht_categories_updated', { detail: { category: catName } }));
          window.dispatchEvent(new CustomEvent('ht_field_specs_updated', { detail: { category: catName } }));
        }
        if (activeTab === catName) {
          setActiveTab(updated[0] || 'RMUMD');
        }
        logMasterDataActivity('DELETE', catName, `Deleted Master Data Category "${catName}" and all associated options`);
        toast.success(`Category "${catName}" deleted successfully!`);
      } else if (deletePasswordModal.type === 'FIELD' && deletePasswordModal.targetId) {
        const fieldKey = deletePasswordModal.targetId;
        const fieldLabel = deletePasswordModal.targetName;
        const sectionTitle = groupedFields.find(g => g.fieldKey === fieldKey)?.section || 'Equipment Details';
        const sectionKey = sectionTitle.toLowerCase().replace(/[^a-z0-9]/g, '_');

        // 1. Delete from Field Spec service
        await htYardFieldSpecService.deleteFieldSpec(activeTab, fieldKey, sectionKey);

        // 2. Delete all options belonging to this field in this category
        const fieldOptions = options.filter(o => o.fieldKey === fieldKey);
        for (const opt of fieldOptions) {
          await htYardMasterDataService.deleteMasterOption(opt.id, activeTab, opt.optionValue, opt.fieldKey);
        }

        // 3. Remove from fieldTargetsMap and localStorage
        setFieldTargetsMap(prev => {
          const currentList = prev[activeTab] || [];
          const updatedList = currentList.filter(t => t.key !== fieldKey);
          const updated = {
            ...prev,
            [activeTab]: updatedList
          };
          try {
            localStorage.setItem('ht_custom_field_targets', JSON.stringify(updated));
          } catch (err) {
            console.debug('Failed to save ht_custom_field_targets', err);
          }
          return updated;
        });

        logMasterDataActivity('DELETE', fieldLabel, `Deleted field "${fieldLabel}" (${fieldKey}) and all associated choices from category "${activeTab}"`);
        toast.success(`Field "${fieldLabel}" deleted successfully!`);
        await loadCustomSpecs();
        await loadOptions();
      } else if (deletePasswordModal.type === 'OPTION' && deletePasswordModal.targetId) {
        await htYardMasterDataService.deleteMasterOption(deletePasswordModal.targetId, activeTab, deletePasswordModal.targetName);
        logMasterDataActivity('DELETE', deletePasswordModal.targetName, `Deleted choice option "${deletePasswordModal.targetName}" from category "${activeTab}"`);
        toast.success(`Option "${deletePasswordModal.targetName}" deleted successfully!`);
        loadOptions();
      }

      setDeletePasswordModal({
        isOpen: false,
        type: 'OPTION',
        targetName: '',
        passwordInput: '',
        isVerifying: false
      });
    } catch (err) {
      toast.error('Failed to verify password and delete item');
      setDeletePasswordModal(prev => ({ ...prev, isVerifying: false }));
    }
  };

  const handleResetDefaults = async () => {
    if (!confirm(`Restore default seed options for category ${activeTab}? Custom local additions will be refreshed.`)) return;
    try {
      await htYardMasterDataService.resetToInitialSeed(activeTab);
      toast.success('Default options restored');
      loadOptions();
    } catch (error) {
      toast.error('Failed to restore defaults');
    }
  };

  // Section Header Management Handlers
  const handleCreateSectionHeader = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSectionHeaderInput.trim()) return;
    setIsSectionOpInProgress(true);
    try {
      await htYardFieldSpecService.saveSection(activeTab, newSectionHeaderInput.trim());
      toast.success(`Created section "${newSectionHeaderInput.trim()}"`);
      setNewSectionHeaderInput('');
      await loadCustomSpecs();
      await loadOptions();
    } catch (err) {
      toast.error('Failed to create section');
    } finally {
      setIsSectionOpInProgress(false);
    }
  };

  const handleSaveRenameSectionHeader = async (oldName: string, newName: string) => {
    if (!newName.trim() || oldName === newName.trim()) {
      setEditingSectionHeader(null);
      return;
    }
    setIsSectionOpInProgress(true);
    try {
      await htYardFieldSpecService.renameSection(activeTab, oldName, newName.trim());
      toast.success(`Renamed section to "${newName.trim()}"`);
      setEditingSectionHeader(null);
      if (selectedSection === oldName) setSelectedSection(newName.trim());
      await loadCustomSpecs();
      await loadOptions();
    } catch (err) {
      toast.error('Failed to rename section');
    } finally {
      setIsSectionOpInProgress(false);
    }
  };

  const handleDeleteSectionHeader = async (sectionName: string) => {
    if (!window.confirm(`Are you sure you want to delete section header "${sectionName}" and all its questions from this category?`)) {
      return;
    }
    setIsSectionOpInProgress(true);
    try {
      await htYardFieldSpecService.deleteSection(activeTab, sectionName);
      toast.success(`Deleted section "${sectionName}"`);
      if (selectedSection === sectionName) setSelectedSection('All');
      await loadCustomSpecs();
      await loadOptions();
    } catch (err) {
      toast.error('Failed to delete section');
    } finally {
      setIsSectionOpInProgress(false);
    }
  };

  const availableFieldTargets = fieldTargetsMap[activeTab] || [];

  // Group options by field target key with full baseline + custom field spec merge and hierarchical sub-questions
  const allGroupedFields = useMemo(() => {
    type GroupItem = { 
      fieldKey: string; 
      label: string; 
      section?: string; 
      category: HTMasterCategory; 
      fieldType: HTFieldType;
      unit?: string;
      placeholder?: string;
      isCustom?: boolean;
      parentFieldKey?: string;
      entryOrder: number;
      items: HTMasterOption[];
      subQuestions: GroupItem[];
    };
    const map = new Map<string, GroupItem>();
    let entrySeq = 0;

    const hiddenSections: string[] = (() => {
      try {
        const raw = localStorage.getItem(`ht_hidden_sections_${activeTab}`);
        return raw ? JSON.parse(raw) : [];
      } catch {
        return [];
      }
    })();

    const sectionRenames: Record<string, string> = (() => {
      try {
        const raw = localStorage.getItem(`ht_section_renames_${activeTab}`);
        return raw ? JSON.parse(raw) : {};
      } catch {
        return {};
      }
    })();

    // 1. Module Spec baseline fields from HT_YARD_FIELD_SPECS for this category
    const moduleType = CATEGORY_TO_MODULE_MAP[activeTab] || 'RMU';
    const baseModule = HT_YARD_FIELD_SPECS[moduleType];
    if (baseModule) {
      baseModule.sections.forEach(sec => {
        const isHidden = hiddenSections.some(h => 
          h.toLowerCase() === sec.sectionKey.toLowerCase() || 
          h.toLowerCase() === sec.title.toLowerCase()
        );
        if (isHidden) return;
        const renamedTitle = sectionRenames[sec.sectionKey] || sectionRenames[sec.title] || sec.title;

        sec.fields.forEach(f => {
          entrySeq++;
          map.set(f.key, {
            fieldKey: f.key,
            label: f.label,
            section: renamedTitle,
            category: activeTab,
            fieldType: f.type || 'text',
            unit: f.unit,
            placeholder: f.placeholder,
            parentFieldKey: f.parentFieldKey,
            isCustom: false,
            entryOrder: (f as any).displayOrder || entrySeq,
            items: [],
            subQuestions: []
          });

          // Also check baseline subFields
          if ((f as any).subFields && Array.isArray((f as any).subFields)) {
            (f as any).subFields.forEach((subF: any) => {
              if (!map.has(subF.key)) {
                entrySeq++;
                map.set(subF.key, {
                  fieldKey: subF.key,
                  label: subF.label,
                  section: renamedTitle,
                  category: activeTab,
                  fieldType: subF.type || 'select',
                  unit: subF.unit,
                  placeholder: subF.placeholder,
                  parentFieldKey: subF.parentFieldKey || f.key,
                  isCustom: false,
                  entryOrder: (subF as any).displayOrder || entrySeq,
                  items: [],
                  subQuestions: []
                });
              }
            });
          }
        });
      });
    }

    // 2. Pre-populate with all known field targets for activeTab in entry order
    availableFieldTargets.forEach(t => {
      const isHidden = hiddenSections.some(h => h.toLowerCase() === t.section?.toLowerCase());
      if (isHidden) return;
      const renamedSection = t.section ? (sectionRenames[t.section] || t.section) : undefined;

      if (!map.has(t.key)) {
        entrySeq++;
        map.set(t.key, {
          fieldKey: t.key,
          label: t.label,
          section: renamedSection,
          category: activeTab,
          fieldType: 'select',
          parentFieldKey: t.parentFieldKey,
          isCustom: true,
          entryOrder: entrySeq,
          items: [],
          subQuestions: []
        });
      } else {
        const existing = map.get(t.key)!;
        if (renamedSection) existing.section = renamedSection;
        if (t.parentFieldKey) existing.parentFieldKey = t.parentFieldKey;
      }
    });

    // 3. Apply custom field specs overrides
    customFieldSpecs.forEach(cs => {
      if (cs.isActive === false) {
        map.delete(cs.fieldKey);
        return;
      }
      const isHidden = hiddenSections.some(h => 
        h.toLowerCase() === cs.sectionKey?.toLowerCase() || 
        h.toLowerCase() === cs.sectionTitle?.toLowerCase()
      );
      if (isHidden) {
        map.delete(cs.fieldKey);
        return;
      }
      const renamedSection = cs.sectionTitle ? (sectionRenames[cs.sectionKey] || sectionRenames[cs.sectionTitle] || cs.sectionTitle) : undefined;
      const existing = map.get(cs.fieldKey);
      const existingOrder = cs.displayOrder || existing?.entryOrder || (++entrySeq);

      map.set(cs.fieldKey, {
        fieldKey: cs.fieldKey,
        label: cs.fieldLabel,
        section: renamedSection,
        category: activeTab,
        fieldType: cs.fieldType || 'select',
        unit: cs.unit,
        placeholder: cs.placeholder,
        parentFieldKey: cs.parentFieldKey !== undefined ? cs.parentFieldKey : map.get(cs.fieldKey)?.parentFieldKey,
        isCustom: cs.isCustom ?? true,
        entryOrder: existingOrder,
        items: map.get(cs.fieldKey)?.items || [],
        subQuestions: []
      });
    });

    // 4. Add actual option choices to the field items
    options.forEach(opt => {
      const key = opt.fieldKey || 'generic';
      if (!map.has(key)) {
        const friendly = availableFieldTargets.find(t => t.key === key);
        const sec = friendly?.section || opt.section;
        const isHidden = sec ? hiddenSections.some(h => h.toLowerCase() === sec.toLowerCase()) : false;
        if (isHidden) return;
        const renamedSec = sec ? (sectionRenames[sec] || sec) : undefined;
        entrySeq++;

        map.set(key, {
          fieldKey: key,
          label: friendly ? friendly.label : key,
          section: renamedSec,
          category: activeTab,
          fieldType: 'select',
          parentFieldKey: opt.parentFieldKey,
          isCustom: true,
          entryOrder: entrySeq,
          items: [],
          subQuestions: []
        });
      }
      map.get(key)!.items.push(opt);
    });

    // 5. Build hierarchy: nest items with parentFieldKey under their parent question
    const rootList: GroupItem[] = [];
    const allItems = Array.from(map.values());
    allItems.forEach(item => { item.subQuestions = []; });

    allItems.forEach(item => {
      const pKey = item.parentFieldKey?.trim().toLowerCase();
      const parent = pKey 
        ? (map.get(item.parentFieldKey!) || Array.from(map.values()).find(m => m.fieldKey.toLowerCase() === pKey))
        : null;

      if (parent && parent.fieldKey !== item.fieldKey) {
        parent.subQuestions.push(item);
      } else {
        rootList.push(item);
      }
    });

    const extractOrderNum = (label: string): number | null => {
      const m = (label || '').trim().match(/^(\d+)[.)\-\s]/);
      return m ? parseInt(m[1], 10) : null;
    };

    const sortQuestionsByOrder = (items: GroupItem[]): GroupItem[] => {
      return [...items].sort((a, b) => {
        const numA = extractOrderNum(a.label);
        const numB = extractOrderNum(b.label);

        // If both have explicit serial numbers in their names (e.g. 1. and 2.)
        if (numA !== null && numB !== null) {
          if (numA !== numB) return numA - numB;
          return a.entryOrder - b.entryOrder;
        }

        // If one has an explicit serial number and the other does not
        if (numA !== null && numB === null) {
          return numA - (100000 + b.entryOrder);
        }
        if (numA === null && numB !== null) {
          return (100000 + a.entryOrder) - numB;
        }

        // Neither has explicit number prefix -> strictly preserve order of entry!
        return a.entryOrder - b.entryOrder;
      });
    };

    // Sort subQuestions for all root items strictly as per entry order / serial number
    rootList.forEach(parent => {
      parent.subQuestions = sortQuestionsByOrder(parent.subQuestions);
    });

    // Map section baseline order
    const sectionIndexMap = new Map<string, number>();
    if (baseModule) {
      baseModule.sections.forEach((s, idx) => {
        const renamed = sectionRenames[s.sectionKey] || sectionRenames[s.title] || s.title;
        sectionIndexMap.set(renamed.toLowerCase(), idx);
      });
    }

    // Sort rootList by section order first, then strictly as per order of entry / serial number
    rootList.sort((a, b) => {
      const secA = (a.section || '').toLowerCase();
      const secB = (b.section || '').toLowerCase();
      if (secA !== secB) {
        const idxA = sectionIndexMap.has(secA) ? sectionIndexMap.get(secA)! : 9999;
        const idxB = sectionIndexMap.has(secB) ? sectionIndexMap.get(secB)! : 9999;
        if (idxA !== idxB) return idxA - idxB;
      }

      const numA = extractOrderNum(a.label);
      const numB = extractOrderNum(b.label);

      if (numA !== null && numB !== null) {
        if (numA !== numB) return numA - numB;
        return a.entryOrder - b.entryOrder;
      }
      if (numA !== null && numB === null) {
        return numA - (100000 + b.entryOrder);
      }
      if (numA === null && numB !== null) {
        return (100000 + a.entryOrder) - numB;
      }
      return a.entryOrder - b.entryOrder;
    });

    return rootList.filter(g => {
      const matchesSearch = searchQuery === '' || 
        g.label.toLowerCase().includes(searchQuery.toLowerCase()) || 
        g.fieldKey.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (g.section && g.section.toLowerCase().includes(searchQuery.toLowerCase())) ||
        g.fieldType.toLowerCase().includes(searchQuery.toLowerCase()) ||
        g.items.some(i => i.optionValue.toLowerCase().includes(searchQuery.toLowerCase())) ||
        g.subQuestions.some(sub => 
          sub.label.toLowerCase().includes(searchQuery.toLowerCase()) ||
          sub.fieldKey.toLowerCase().includes(searchQuery.toLowerCase()) ||
          sub.items.some(i => i.optionValue.toLowerCase().includes(searchQuery.toLowerCase()))
        );

      const matchesFieldKey = selectedFieldKey === 'All' || g.fieldKey === selectedFieldKey;
      return matchesSearch && matchesFieldKey;
    });
  }, [options, activeTab, searchQuery, selectedFieldKey, fieldTargetsMap, customFieldSpecs]);

  // Section-filtered grouped fields for on-screen list rendering
  const groupedFields = useMemo(() => {
    if (selectedSection === 'All') return allGroupedFields;
    return allGroupedFields.filter(g => g.section === selectedSection);
  }, [allGroupedFields, selectedSection]);

  // Available unique sections in activeTab derived from groupedFields + baseline + custom registered sections
  const availableSections = useMemo(() => {
    const sectionsSet = new Set<string>();
    const hiddenSections: string[] = (() => {
      try {
        const raw = localStorage.getItem(`ht_hidden_sections_${activeTab}`);
        return raw ? JSON.parse(raw) : [];
      } catch {
        return [];
      }
    })();
    const sectionRenames: Record<string, string> = (() => {
      try {
        const raw = localStorage.getItem(`ht_section_renames_${activeTab}`);
        return raw ? JSON.parse(raw) : {};
      } catch {
        return {};
      }
    })();

    // 1. From baseline
    const moduleType = CATEGORY_TO_MODULE_MAP[activeTab] || 'RMU';
    const baseModule = HT_YARD_FIELD_SPECS[moduleType];
    if (baseModule) {
      baseModule.sections.forEach(s => {
        const isHidden = hiddenSections.some(h => 
          h.toLowerCase() === s.sectionKey.toLowerCase() || 
          h.toLowerCase() === s.title.toLowerCase()
        );
        if (!isHidden) {
          const renamed = sectionRenames[s.sectionKey] || sectionRenames[s.title] || s.title;
          sectionsSet.add(renamed);
        }
      });
    }

    // 2. From custom registered sections
    const customSections = htYardFieldSpecService.getCustomSections(activeTab);
    customSections.forEach(cs => {
      const isHidden = hiddenSections.some(h => 
        h.toLowerCase() === cs.sectionKey.toLowerCase() || 
        h.toLowerCase() === cs.title.toLowerCase()
      );
      if (!isHidden) {
        const renamed = sectionRenames[cs.sectionKey] || sectionRenames[cs.title] || cs.title;
        sectionsSet.add(renamed);
      }
    });

    // 3. From grouped fields
    allGroupedFields.forEach(t => {
      if (t.section) {
        const isHidden = hiddenSections.some(h => h.toLowerCase() === t.section!.toLowerCase());
        if (!isHidden) sectionsSet.add(t.section);
      }
    });

    return Array.from(sectionsSet);
  }, [allGroupedFields, activeTab]);

  // Active viewing target group for List Modal
  const activeViewingGroup = useMemo(() => {
    if (!viewingTargetKey) return null;
    return allGroupedFields.find(g => g.fieldKey === viewingTargetKey) || null;
  }, [viewingTargetKey, allGroupedFields]);

  // Category helpers for custom dropdown
  const getCategoryIcon = (cat: string) => {
    if (cat === 'RMUMD') return '🔄';
    if (cat === 'TRMaster Data') return '⚡';
    if (cat === 'LTKMD') return '📦';
    if (cat === 'Cable Details') return '🔌';
    if (cat === 'HTYardCommon') return '🏞️';
    if (cat === 'VCB' || cat === 'VCBMD') return '🔘';
    if (cat === 'Switchgear') return '🎛️';
    if (cat === 'HT_Panel' || cat === 'HT Panel') return '🚪';
    if (cat === 'Meter_Cubicle' || cat === 'Meter Cubicle') return '⏱️';
    if (cat === 'CSS') return '🏬';
    return '📁';
  };

  const getCategoryFriendlyLabel = (cat: string) => {
    if (cat === 'RMUMD') return 'Ring Main Unit (RMU)';
    if (cat === 'TRMaster Data') return 'Transformer';
    if (cat === 'LTKMD') return 'LT Kiosk';
    if (cat === 'Cable Details') return 'Cable Details';
    if (cat === 'HTYardCommon') return 'Yard Common';
    if (cat === 'VCB' || cat === 'VCBMD') return 'Vacuum Circuit Breaker (VCB)';
    if (cat === 'Switchgear') return 'Switchgear';
    if (cat === 'HT_Panel' || cat === 'HT Panel') return 'HT Panel';
    if (cat === 'Meter_Cubicle' || cat === 'Meter Cubicle') return 'Meter Cubicle';
    if (cat === 'CSS') return 'Compact Substation (CSS)';
    return cat;
  };

  const filteredCategories = useMemo(() => {
    if (!categorySearchQuery.trim()) return categories;
    const q = categorySearchQuery.toLowerCase();
    return categories.filter(c => 
      c.toLowerCase().includes(q) || 
      getCategoryFriendlyLabel(c).toLowerCase().includes(q)
    );
  }, [categories, categorySearchQuery]);

  return (
    <div className="min-h-screen bg-white dark:bg-slate-950 p-6 lg:p-10 font-sans">
      <MobileTopBar title="MASTER DATA" parentPath="/mobile-home" />
      
      {/* Page Header (Executive Command Center Redesign) */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200/90 dark:border-slate-800 rounded-3xl p-6 shadow-sm mb-6 transition-all">
        {/* Tier 1: Title, Metrics & Primary Actions */}
        <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-5 pb-5 border-b border-slate-100 dark:border-slate-800/80">
          {/* Left: Branding & Metrics */}
          <div className="space-y-3">
            <div className="flex items-center gap-3.5">
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-tr from-emerald-600 to-teal-500 text-white flex items-center justify-center shadow-md shadow-emerald-600/20 shrink-0">
                <Box className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-xl font-extrabold text-slate-900 dark:text-white tracking-tight flex items-center gap-2">
                  HT Master Data Management
                </h1>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Configure form field targets, equipment categories, and dropdown choices across HT Yard audits.
                </p>
              </div>
            </div>

            {/* Micro-Metrics Badges */}
            <div className="flex items-center gap-2 flex-wrap pl-0.5">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-extrabold bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 border border-emerald-200/60 dark:border-emerald-800/60">
                <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                {categories.length} Categories
              </span>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-extrabold bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 border border-blue-200/60 dark:border-blue-800/60">
                <Tag className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                {allGroupedFields.length} Form Fields
              </span>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-extrabold bg-amber-50 dark:bg-amber-950/50 text-amber-700 dark:text-amber-300 border border-amber-200/60 dark:border-amber-800/60">
                <List className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                {options.length} Dropdown Choices
              </span>

              <div className="hidden md:flex items-center gap-2 ml-2 pl-2 border-l border-slate-200 dark:border-slate-700 text-xs">
                <Link
                  to="/operations/ppm-calendar"
                  className="text-slate-500 hover:text-emerald-600 dark:text-slate-400 dark:hover:text-emerald-400 font-bold flex items-center gap-1 transition-colors"
                >
                  <Calendar className="w-3.5 h-3.5" /> PPM Calendar
                </Link>
                <span className="text-slate-300 dark:text-slate-700">•</span>
                <Link
                  to="/operations/asset-qr-center"
                  className="text-slate-500 hover:text-emerald-600 dark:text-slate-400 dark:hover:text-emerald-400 font-bold flex items-center gap-1 transition-colors"
                >
                  <QrCode className="w-3.5 h-3.5" /> Asset QR Tags
                </Link>
              </div>
            </div>
          </div>

          {/* Right: Consolidated Action Toolbar */}
          <div className="flex items-center gap-2.5 flex-wrap">
            {/* View Switcher */}
            <div className="flex items-center bg-slate-100 dark:bg-slate-800/90 p-1 rounded-2xl border border-slate-200/80 dark:border-slate-700 text-xs font-bold shadow-2xs">
              <button
                onClick={() => setViewMode('grouped')}
                className={`px-3 py-1.5 rounded-xl transition-all flex items-center gap-1.5 cursor-pointer ${
                  viewMode === 'grouped'
                    ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs font-extrabold'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <Layers className="w-3.5 h-3.5" /> Grouped Cards
              </button>
              <button
                onClick={() => setViewMode('flat')}
                className={`px-3 py-1.5 rounded-xl transition-all flex items-center gap-1.5 cursor-pointer ${
                  viewMode === 'flat'
                    ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs font-extrabold'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <List className="w-3.5 h-3.5" /> All Items ({options.length})
              </button>
            </div>

            {/* Utility Tools */}
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setShowSectionManagerModal(true)}
                title="Manage Section Headers in this Category"
                className="px-3.5 py-2 bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 rounded-2xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-2xs cursor-pointer"
              >
                <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> Section Headers ({availableSections.length})
              </button>

              <button
                onClick={() => setShowTemplateInfoModal(true)}
                title="Open Template Guide & Reference"
                className="px-3 py-2 border border-slate-200 dark:border-slate-700 rounded-2xl text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors flex items-center gap-1.5 shadow-2xs cursor-pointer"
              >
                <BookOpen className="w-3.5 h-3.5 text-indigo-500" /> Guide
              </button>

              <button
                onClick={() => setShowBulkUploadModal(true)}
                title="Bulk Upload choices from Excel/CSV"
                className="px-3.5 py-2 bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/60 dark:hover:bg-indigo-900/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800 rounded-2xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-2xs cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5 text-indigo-600 dark:text-indigo-400" /> Bulk Upload
              </button>

              <button
                onClick={handleResetDefaults}
                title="Reset active category defaults"
                className="p-2 border border-slate-200 dark:border-slate-700 rounded-2xl text-slate-500 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors shadow-2xs cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Primary Action Buttons */}
            <div className="flex items-center gap-2">
              <button
                onClick={() => handleOpenAddQuestionModal()}
                className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 dark:bg-slate-800 dark:hover:bg-slate-700 text-white rounded-2xl text-xs font-bold shadow-xs transition-all flex items-center gap-1.5 cursor-pointer"
                title="Create a new target field / question"
              >
                <Plus className="w-3.5 h-3.5 text-emerald-400" /> + Add Question
              </button>

              <button
                onClick={() => {
                  const defaultKey = availableFieldTargets[0]?.key || 'mfr_name';
                  setEditingOption({ category: activeTab, fieldKey: defaultKey, optionValue: '', manufacturer: '' });
                  setIsCustomKey(false);
                  setShowAddModal(true);
                }}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-2xl text-xs font-bold shadow-md shadow-emerald-600/20 transition-all flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-4 h-4" /> + Option Choice
              </button>
            </div>
          </div>
        </div>

        {/* Tier 2: Sleek Interactive Category Dropdown Picker */}
        <div className="mt-4 pt-3 flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-t border-slate-100 dark:border-slate-800/80">
          <div className="flex items-center gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-500 shrink-0 flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                Category:
              </span>

              {/* Category Dropdown Picker */}
              <div className="relative" ref={categoryDropdownRef}>
                <button
                  type="button"
                  onClick={() => setIsCategoryDropdownOpen(prev => !prev)}
                  className="flex items-center gap-2.5 px-3.5 py-2 bg-slate-50 hover:bg-slate-100/90 dark:bg-slate-800/90 dark:hover:bg-slate-700/80 border border-slate-200/80 dark:border-slate-700 rounded-2xl text-xs font-bold text-slate-800 dark:text-white shadow-2xs transition-all cursor-pointer min-w-[240px] justify-between focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
                  aria-haspopup="listbox"
                  aria-expanded={isCategoryDropdownOpen}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-base leading-none">{getCategoryIcon(activeTab)}</span>
                    <span className="truncate text-slate-900 dark:text-slate-100 font-extrabold text-xs">
                      {getCategoryFriendlyLabel(activeTab)}
                    </span>
                    <span className="text-[11px] px-1.5 py-0.5 rounded-md font-mono font-bold bg-emerald-100 dark:bg-emerald-950/80 text-emerald-700 dark:text-emerald-300 shrink-0 border border-emerald-200/60 dark:border-emerald-800/60">
                      {activeTab}
                    </span>
                  </div>
                  <ChevronDown className={`w-4 h-4 text-slate-500 transition-transform duration-200 shrink-0 ${isCategoryDropdownOpen ? 'rotate-180 text-emerald-600' : ''}`} />
                </button>

                {/* Dropdown Menu Panel */}
                {isCategoryDropdownOpen && (
                  <div className="absolute left-0 top-full mt-2 w-80 max-w-[90vw] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-xl shadow-slate-900/10 dark:shadow-black/40 py-2 z-50 animate-in fade-in zoom-in-95 duration-150">
                    {/* Search inside category dropdown if more than 3 categories */}
                    {categories.length > 3 && (
                      <div className="px-3 pb-2 pt-1 border-b border-slate-100 dark:border-slate-800">
                        <div className="relative">
                          <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                          <input
                            type="text"
                            placeholder="Search categories..."
                            value={categorySearchQuery}
                            onChange={(e) => setCategorySearchQuery(e.target.value)}
                            className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-slate-800 dark:text-slate-200 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-emerald-500 focus:border-emerald-500"
                            autoFocus
                          />
                        </div>
                      </div>
                    )}

                    <div className="max-h-64 overflow-y-auto p-1.5 space-y-1 scrollbar-thin">
                      {filteredCategories.map((c) => {
                        const isActive = activeTab === c;
                        const icon = getCategoryIcon(c);
                        const label = getCategoryFriendlyLabel(c);
                        const isCustom = !defaultCategories.includes(c);

                        return (
                          <div
                            key={c}
                            onClick={() => {
                              setActiveTab(c as HTMasterCategory);
                              setIsCategoryDropdownOpen(false);
                              setCategorySearchQuery('');
                            }}
                            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer group ${
                              isActive
                                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-900 dark:text-emerald-200 font-bold border border-emerald-200/60 dark:border-emerald-800/60'
                                : 'text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              <span className="text-base shrink-0">{icon}</span>
                              <div className="min-w-0 text-left">
                                <div className="truncate font-bold flex items-center gap-1.5">
                                  {label}
                                  {isCustom && (
                                    <span className="text-[11px] px-1 py-0.2 rounded bg-amber-100 dark:bg-amber-950/80 text-amber-700 dark:text-amber-300 font-normal">
                                      Custom
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] font-mono text-slate-500 dark:text-slate-500 truncate">
                                  {c}
                                </div>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0 ml-2">
                              {isActive && (
                                <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                              )}
                            </div>
                          </div>
                        );
                      })}
                      {filteredCategories.length === 0 && (
                        <div className="px-3 py-4 text-center text-xs text-slate-500">
                          No category found for "{categorySearchQuery}"
                        </div>
                      )}
                    </div>

                    {/* Footer inside dropdown */}
                    <div className="px-2 pt-1.5 mt-1 border-t border-slate-100 dark:border-slate-800">
                      <button
                        type="button"
                        onClick={() => {
                          setIsCategoryDropdownOpen(false);
                          setShowAddCategoryModal(true);
                        }}
                        className="w-full flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-xl text-xs font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/50 hover:bg-emerald-100 dark:hover:bg-emerald-900/60 transition-colors cursor-pointer"
                      >
                        <Plus className="w-3.5 h-3.5" /> + New Category
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Quick Action Button next to dropdown */}
            <button
              onClick={() => setShowAddCategoryModal(true)}
              className="px-3 py-2 rounded-2xl text-xs font-bold border border-dashed border-emerald-400/80 dark:border-emerald-600/80 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer shadow-2xs"
              title="Create a new equipment category"
            >
              <Plus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> + New Category
            </button>
          </div>

          {/* Right Action: Delete active category */}
          <div className="flex items-center gap-2 shrink-0 justify-end">
            <button
              onClick={(e) => promptDeleteCategory(activeTab, e)}
              className="px-3.5 py-2 rounded-2xl text-xs font-bold text-rose-600 hover:text-rose-700 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 border border-transparent hover:border-rose-200 dark:hover:border-rose-900/40 transition-all flex items-center gap-1.5 cursor-pointer shadow-2xs"
              title={`Delete Category "${activeTab}"`}
            >
              <Trash2 className="w-3.5 h-3.5" /> Delete Category
            </button>
          </div>
        </div>
      </div>

      {/* Section Filter Pills */}
      {availableSections.length > 0 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 mb-4 scrollbar-thin">
          <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-500 shrink-0 mr-1.5 flex items-center gap-1">
            <Layers className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> Section:
          </span>
          <button
            onClick={() => {
              setSelectedSection('All');
              setSelectedFieldKey('All');
            }}
            className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap flex items-center gap-1.5 shrink-0 cursor-pointer ${
              selectedSection === 'All'
                ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/20'
                : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300'
            }`}
          >
            All Sections
            <span className={`px-1.5 py-0.5 rounded-full text-[11px] font-extrabold ${selectedSection === 'All' ? 'bg-white/20 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'}`}>
              {allGroupedFields.length}
            </span>
          </button>
          {availableSections.map((sec) => {
            const count = allGroupedFields.filter(t => t.section === sec).length;
            const isSelected = selectedSection === sec;
            return (
              <button
                key={sec}
                onClick={() => {
                  setSelectedSection(sec);
                  setSelectedFieldKey('All');
                }}
                className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all whitespace-nowrap flex items-center gap-1.5 shrink-0 cursor-pointer ${
                  isSelected
                    ? 'bg-emerald-600 text-white shadow-sm shadow-emerald-600/20'
                    : 'bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300'
                }`}
              >
                📑 {sec}
                <span className={`px-1.5 py-0.5 rounded-full text-[11px] font-extrabold ${isSelected ? 'bg-white/20 text-white' : 'bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300'}`}>
                  {count}
                </span>
              </button>
            );
          })}

          <button
            onClick={() => setShowSectionManagerModal(true)}
            className="px-2.5 py-1.5 rounded-xl text-xs font-bold border border-dashed border-emerald-400 dark:border-emerald-700 text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 transition-colors whitespace-nowrap flex items-center gap-1 cursor-pointer shrink-0"
            title="Create or Manage Section Headers"
          >
            <Plus className="w-3 h-3" /> Add Section
          </button>
        </div>
      )}

      {/* Active Section Quick Actions Banner */}
      {selectedSection !== 'All' && (
        <div className="mb-5 p-3.5 rounded-2xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200/70 dark:border-emerald-800/60 flex items-center justify-between gap-3 flex-wrap animate-in fade-in">
          <div className="flex items-center gap-2 min-w-0">
            <span className="p-1.5 rounded-xl bg-emerald-600 text-white shrink-0">
              <Layers className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h3 className="text-xs font-extrabold text-emerald-900 dark:text-emerald-200 truncate">
                Active Section: {selectedSection}
              </h3>
              <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                {groupedFields.filter(g => g.section === selectedSection).length} questions configured
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              onClick={() => {
                setEditingSectionHeader({ oldName: selectedSection, newName: selectedSection });
                setShowSectionManagerModal(true);
              }}
              className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-800 hover:bg-emerald-100 text-slate-700 dark:text-slate-200 border border-emerald-200 dark:border-slate-700 text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Edit2 className="w-3 h-3 text-emerald-600" /> Rename
            </button>
            <button
              onClick={() => handleDeleteSectionHeader(selectedSection)}
              className="px-2.5 py-1.5 rounded-xl bg-white dark:bg-slate-800 hover:bg-rose-50 text-rose-600 dark:text-rose-400 border border-rose-200 dark:border-rose-900/60 text-xs font-bold flex items-center gap-1 cursor-pointer"
            >
              <Trash2 className="w-3 h-3 text-rose-500" /> Delete Section
            </button>
            <button
              onClick={() => handleOpenAddQuestionModal(undefined, undefined, selectedSection)}
              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold flex items-center gap-1 shadow-xs cursor-pointer"
            >
              <Plus className="w-3 h-3" /> + Add Question Here
            </button>
          </div>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="flex flex-col sm:flex-row items-center justify-between gap-3 mb-6">
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <div className="relative flex-1 sm:flex-initial">
            <select
              value={selectedFieldKey}
              onChange={(e) => setSelectedFieldKey(e.target.value)}
              className="w-full sm:w-auto pl-3.5 pr-8 py-2 border border-slate-200 dark:border-slate-700 rounded-2xl text-xs font-semibold bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500"
            >
              <option value="All">Filter by Target Field: All ({availableFieldTargets.length})</option>
              {availableSections.map(sec => (
                <optgroup key={sec} label={`📁 ${sec}`}>
                  {availableFieldTargets
                    .filter(t => t.section === sec)
                    .map(t => (
                      <option key={t.key} value={t.key}>
                        {t.label}
                      </option>
                    ))}
                </optgroup>
              ))}
              {availableFieldTargets.filter(t => !t.section).length > 0 && (
                <optgroup label="📁 Other Fields">
                  {availableFieldTargets
                    .filter(t => !t.section)
                    .map(t => (
                      <option key={t.key} value={t.key}>
                        {t.label}
                      </option>
                    ))}
                </optgroup>
              )}
            </select>
          </div>

          {viewMode === 'grouped' && (
            <div className="flex items-center gap-1.5 border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-1 rounded-2xl">
              <button
                onClick={() => {
                  const all: Record<string, boolean> = {};
                  groupedFields.forEach(g => { all[g.fieldKey] = true; });
                  setExpandedKeys(all);
                }}
                className="px-2.5 py-1 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-1"
                title="Expand all fields to see choices"
              >
                <Maximize2 className="w-3.5 h-3.5 text-emerald-600" /> Expand All
              </button>
              <button
                onClick={() => setExpandedKeys({})}
                className="px-2.5 py-1 rounded-xl text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-1"
                title="Collapse all fields"
              >
                <Minimize2 className="w-3.5 h-3.5 text-slate-500" /> Collapse All
              </button>
            </div>
          )}
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
          <input
            type="text"
            placeholder="Search choices or fields..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-9 pr-4 py-2 border border-slate-200 dark:border-slate-700 rounded-2xl text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:border-emerald-500 focus:ring-1 focus:ring-emerald-500 placeholder-slate-400"
          />
        </div>
      </div>

      {/* Main Content Area */}
      {viewMode === 'grouped' ? (
        /* Accordion / Expandable Fields Layout */
        <div className="space-y-3.5">
          {loading && groupedFields.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-3xl p-12 text-center text-sm text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800">
              <RefreshCw className="w-5 h-5 animate-spin mx-auto mb-2 text-emerald-600" /> Loading dropdown options for {activeTab}...
            </div>
          ) : groupedFields.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-3xl p-12 text-center text-sm text-slate-500 dark:text-slate-400 border border-slate-200 dark:border-slate-800">
              No fields or choices found for {activeTab}{selectedSection !== 'All' ? ` in section "${selectedSection}"` : ''}.
            </div>
          ) : (
            groupedFields.map((group) => {
              const isExpanded = !!expandedKeys[group.fieldKey];
              const sampleCount = 4;
              const samples = group.items.slice(0, sampleCount);
              const remainingCount = group.items.length - sampleCount;

              return (
                <div
                  key={group.fieldKey}
                  id={`field-card-${group.fieldKey}`}
                  data-field-key={group.fieldKey}
                  className={`bg-white dark:bg-slate-900 border rounded-3xl transition-all shadow-2xs overflow-hidden ${
                    isExpanded
                      ? 'border-emerald-500/60 dark:border-emerald-500/50 ring-2 ring-emerald-500/10'
                      : 'border-slate-200/80 dark:border-slate-800/80 hover:border-slate-300 dark:hover:border-slate-700'
                  }`}
                >
                  {/* Accordion Header Card */}
                  <div
                    onClick={() => setExpandedKeys(prev => ({ ...prev, [group.fieldKey]: !prev[group.fieldKey] }))}
                    className="p-4 sm:p-5 flex items-center justify-between gap-4 cursor-pointer select-none hover:bg-slate-50/60 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      {(() => {
                        const fieldTheme = getFieldIconAndStyle(group);
                        const IconComponent = fieldTheme.icon;
                        return (
                          <div className={`w-10 h-10 rounded-2xl flex items-center justify-center font-bold text-xs shrink-0 transition-all ${
                            isExpanded
                              ? `${fieldTheme.activeBg} text-white shadow-md`
                              : `${fieldTheme.bgColor} ${fieldTheme.textColor} border ${fieldTheme.borderColor}`
                          }`}>
                            <IconComponent className="w-5 h-5" />
                          </div>
                        );
                      })()}
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="font-extrabold text-slate-900 dark:text-white text-base">
                            {group.label}
                          </h3>
                          <code className="text-[11px] text-slate-500 dark:text-slate-500 font-mono bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded">
                            #{group.fieldKey}
                          </code>
                          {group.section && (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300 border border-blue-200/60 dark:border-blue-800/40">
                              📑 {group.section}
                            </span>
                          )}
                          <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-pink-50 text-pink-600 dark:bg-pink-950/40 dark:text-pink-400 border border-pink-200/60 dark:border-pink-800/40">
                            {group.category}
                          </span>
                          {/* Dynamic Control Type Badge */}
                          {group.fieldType === 'select' || group.fieldType === 'searchable_select' || group.fieldType === 'cascading_select' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                              📋 Dropdown ({group.items.length} choices)
                            </span>
                          ) : group.fieldType === 'gps_location' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border border-rose-200 dark:border-rose-800">
                              📍 GPS Geo-Tagging (Auto-Fetch)
                            </span>
                          ) : group.fieldType === 'lifespan_calculator' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                              ⏳ Life Span & Health Analyzer
                            </span>
                          ) : group.fieldType === 'model_catalog_autofill' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                              🤖 Smart Catalog Auto-Fill
                            </span>
                          ) : group.fieldType === 'digital_signature' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                              ✍️ Digital Signoff
                            </span>
                          ) : group.fieldType === 'date' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                              📅 Date Picker
                            </span>
                          ) : group.fieldType === 'number' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                              🔢 Number {group.unit ? `(${group.unit})` : ''}
                            </span>
                          ) : group.fieldType === 'photo' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-cyan-100 text-cyan-800 dark:bg-cyan-950/60 dark:text-cyan-300 border border-cyan-200 dark:border-cyan-800">
                              📷 Photo Field
                            </span>
                          ) : group.fieldType === 'textarea' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-orange-100 text-orange-800 dark:bg-orange-950/60 dark:text-orange-300 border border-orange-200 dark:border-orange-800">
                              📝 Multiline Remarks
                            </span>
                          ) : group.fieldType === 'boolean' ? (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-teal-100 text-teal-800 dark:bg-teal-950/60 dark:text-teal-300 border border-teal-200 dark:border-teal-800">
                              🔘 Toggle / Boolean
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300 border border-purple-200 dark:border-purple-800">
                              🔤 Text Input
                            </span>
                          )}
                        </div>

                        {/* Collapsed Preview Chips */}
                        {!isExpanded && (
                          <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                            {(group.fieldType === 'select' || group.fieldType === 'searchable_select') ? (
                              group.items.length === 0 ? (
                                <span className="text-xs text-slate-500 italic">No dropdown choices configured yet</span>
                              ) : (
                                <>
                                  {samples.map(item => (
                                    <span key={item.id} className="text-xs font-semibold text-slate-600 dark:text-slate-400 bg-slate-100 dark:bg-slate-800 px-2 py-0.5 rounded-lg border border-slate-200/60 dark:border-slate-700/60 truncate max-w-[150px]">
                                      {item.optionValue}
                                    </span>
                                  ))}
                                  {remainingCount > 0 && (
                                    <span className="text-xs font-bold text-indigo-600 dark:text-indigo-400 bg-indigo-50 dark:bg-indigo-950/50 px-2 py-0.5 rounded-lg border border-indigo-200/60 dark:border-indigo-800/40">
                                      +{remainingCount} more...
                                    </span>
                                  )}
                                </>
                              )
                            ) : (
                              <span className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                                Configured as {group.fieldType} field on Site Audit form • Click Settings to convert
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                      {/* Add Follow-up Question Button in Card Header */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenAddQuestionModal(group.fieldKey, group.label, group.section);
                        }}
                        className="px-2.5 py-1.5 rounded-xl bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:hover:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 text-xs font-bold transition-all flex items-center gap-1 shadow-2xs cursor-pointer"
                        title={`Add a follow-up question directly under "${group.label}"`}
                      >
                        <Plus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span className="hidden md:inline">+ Add Follow-up Question</span>
                      </button>

                      {/* Edit Field Settings Button */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          const sectionTitle = group.section || 'Equipment Details';
                          const sectionKey = sectionTitle.toLowerCase().replace(/[^a-z0-9]/g, '_');
                          const moduleType = CATEGORY_TO_MODULE_MAP[activeTab] || 'RMU';
                          setConfiguringField({
                            category: activeTab,
                            moduleType: moduleType,
                            sectionKey: sectionKey,
                            sectionTitle: sectionTitle,
                            fieldKey: group.fieldKey,
                            fieldLabel: group.label,
                            fieldType: group.fieldType,
                            unit: group.unit || '',
                            placeholder: group.placeholder || '',
                            isCustom: group.isCustom,
                            parentFieldKey: group.parentFieldKey,
                            initialChoice: ''
                          });
                          setShowConfigureFieldModal(true);
                        }}
                        className="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-emerald-50 dark:bg-slate-800 dark:hover:bg-emerald-950/60 text-slate-700 hover:text-emerald-700 dark:text-slate-300 dark:hover:text-emerald-300 border border-slate-200/80 dark:border-slate-700 text-xs font-bold transition-all flex items-center gap-1.5 shadow-2xs cursor-pointer"
                        title="Edit Field Label, Section, Control Type, or Units"
                      >
                        <Edit2 className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span className="hidden sm:inline">Edit Field</span>
                      </button>

                      {/* Duplicate Question Button */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenDuplicateModal(group);
                        }}
                        className="px-2.5 py-1.5 rounded-xl bg-slate-100 hover:bg-emerald-50 dark:bg-slate-800 dark:hover:bg-emerald-950/60 text-slate-700 hover:text-emerald-700 dark:text-slate-300 dark:hover:text-emerald-300 border border-slate-200/80 dark:border-slate-700 text-xs font-bold transition-all flex items-center gap-1.5 shadow-2xs cursor-pointer"
                        title="Duplicate question structure with choices & sub-questions (e.g. for Unit 2, Unit 3)"
                      >
                        <Copy className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                        <span className="hidden sm:inline">Duplicate</span>
                      </button>

                      {/* Delete Field Button */}
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          promptDeleteField(group.fieldKey, group.label, group.section);
                        }}
                        className="p-1.5 rounded-xl text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 border border-slate-200/80 dark:border-slate-700 hover:border-rose-200 dark:hover:border-rose-900/60 transition-colors cursor-pointer"
                        title={`Delete Field "${group.label}" & all choices`}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>

                      {(group.fieldType === 'select' || group.fieldType === 'searchable_select') && (
                        <span className={`px-3 py-1 rounded-xl text-xs font-extrabold border transition-colors ${
                          isExpanded
                            ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/80 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                            : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300 border-slate-200/60 dark:border-slate-700/60'
                        }`}>
                          {group.items.length} choices
                        </span>
                      )}

                      <div className={`w-8 h-8 rounded-xl flex items-center justify-center transition-all ${
                        isExpanded
                          ? 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300 rotate-180'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-500 hover:text-slate-600'
                      }`}>
                        <ChevronDown className="w-4 h-4" />
                      </div>
                    </div>
                  </div>

                  {/* Expanded Choices / Control Panel */}
                  {isExpanded && (
                    <div className="p-4 sm:p-5 pt-0 border-t border-slate-100 dark:border-slate-800/80 bg-slate-50/40 dark:bg-slate-900/40">
                      {group.fieldType === 'select' || group.fieldType === 'searchable_select' ? (
                        <>
                          {/* Quick Add Bar */}
                          <form
                            onSubmit={async (e) => {
                              e.preventDefault();
                              const val = (quickAddInputs[group.fieldKey] || '').trim();
                              if (!val) return;
                              try {
                                await htYardMasterDataService.saveMasterOption({
                                  category: activeTab,
                                  fieldKey: group.fieldKey,
                                  optionValue: val,
                                  isActive: true
                                });
                                toast.success(`Added "${val}" to ${group.label}!`);
                                setQuickAddInputs(prev => ({ ...prev, [group.fieldKey]: '' }));
                                // Reload choices
                                const data = await htYardMasterDataService.getMasterOptions(activeTab);
                                setOptions(data);
                              } catch (err: any) {
                                toast.error('Failed to add option');
                              }
                            }}
                            className="mt-4 flex items-center gap-2 bg-white dark:bg-slate-900 p-2 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs"
                          >
                            <input
                              type="text"
                              placeholder={`Type new choice for ${group.label} and hit Enter...`}
                              value={quickAddInputs[group.fieldKey] || ''}
                              onChange={(e) => setQuickAddInputs(prev => ({ ...prev, [group.fieldKey]: e.target.value }))}
                              className="flex-1 bg-transparent px-3 py-1.5 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none placeholder-slate-400"
                            />
                            <button
                              type="submit"
                              className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 shrink-0 cursor-pointer"
                            >
                              <Plus className="w-3.5 h-3.5" /> Add Choice
                            </button>
                          </form>

                          {/* Full List of Choices Grid */}
                          <div className="mt-4">
                            <div className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-500 mb-2.5 flex items-center justify-between flex-wrap gap-2">
                              <span>Available Choices ({group.items.length}):</span>
                              <div className="flex items-center gap-2.5">
                                <button
                                  type="button"
                                  onClick={() => handleDownloadChoiceTemplate(group)}
                                  className="text-xs font-bold text-slate-600 dark:text-slate-300 hover:text-emerald-600 dark:hover:text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer"
                                  title="Download Excel template for this field"
                                >
                                  <Download className="w-3.5 h-3.5 text-indigo-500" /> Excel Template
                                </button>

                                <label className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer">
                                  <Upload className="w-3.5 h-3.5" /> Upload Excel
                                  <input
                                    type="file"
                                    accept=".xlsx,.xls,.csv"
                                    className="hidden"
                                    onChange={(e) => handleUploadChoiceExcel(e, group)}
                                  />
                                </label>

                                <button
                                  type="button"
                                  onClick={() => {
                                    setViewingTargetKey(group.fieldKey);
                                    setListModalSearch('');
                                  }}
                                  className="text-xs font-bold text-emerald-600 dark:text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer"
                                >
                                  <Eye className="w-3.5 h-3.5" /> View All ({group.items.length})
                                </button>
                              </div>
                            </div>

                            {group.items.length === 0 ? (
                              <div className="p-6 text-center text-xs text-slate-500 italic bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                                No choices configured yet for this dropdown. Type above to add one!
                              </div>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                            {group.items.map((opt) => (
                              <div
                                key={opt.id}
                                className="bg-white dark:bg-slate-900 p-3 rounded-2xl border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-2 shadow-2xs hover:border-slate-300 dark:hover:border-slate-700 transition-colors group/item"
                              >
                                {inlineEditingId === opt.id ? (
                                  <input
                                    type="text"
                                    autoFocus
                                    value={inlineEditingValue}
                                    onChange={(e) => setInlineEditingValue(e.target.value)}
                                    onKeyDown={async (e) => {
                                      if (e.key === 'Enter') {
                                        if (!inlineEditingValue.trim()) return;
                                        await htYardMasterDataService.saveMasterOption({ ...opt, optionValue: inlineEditingValue.trim() });
                                        toast.success('Updated choice!');
                                        setInlineEditingId(null);
                                        const data = await htYardMasterDataService.getMasterOptions(activeTab);
                                        setOptions(data);
                                      } else if (e.key === 'Escape') {
                                        setInlineEditingId(null);
                                      }
                                    }}
                                    className="flex-1 bg-slate-50 dark:bg-slate-800 px-2 py-1 text-xs font-bold text-slate-900 dark:text-white rounded-lg border border-emerald-500 focus:outline-none"
                                  />
                                ) : (
                                  <span className="font-bold text-slate-800 dark:text-slate-200 text-xs truncate">
                                    {opt.optionValue}
                                  </span>
                                )}

                                <div className="flex items-center gap-1 shrink-0">
                                  {inlineEditingId === opt.id ? (
                                    <button
                                      onClick={async () => {
                                        if (!inlineEditingValue.trim()) return;
                                        await htYardMasterDataService.saveMasterOption({ ...opt, optionValue: inlineEditingValue.trim() });
                                        toast.success('Updated choice!');
                                        setInlineEditingId(null);
                                        const data = await htYardMasterDataService.getMasterOptions(activeTab);
                                        setOptions(data);
                                      }}
                                      className="p-1 text-emerald-600 hover:text-emerald-700 font-bold text-xs cursor-pointer"
                                    >
                                      Save
                                    </button>
                                  ) : (
                                    <>
                                      <button
                                        onClick={() => {
                                          setInlineEditingId(opt.id);
                                          setInlineEditingValue(opt.optionValue);
                                        }}
                                        className="p-1 text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 rounded-lg transition-colors cursor-pointer"
                                        title="Quick Edit"
                                      >
                                        <Edit2 className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        onClick={() => promptDeleteOption(opt.id, opt.optionValue)}
                                        className="p-1 text-slate-500 hover:text-red-600 dark:hover:text-red-400 rounded-lg transition-colors cursor-pointer"
                                        title="Delete Option"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            ))}
                            </div>
                          )}
                        </div>
                      </>
                    ) : (
                      <div className="mt-4 p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                        <div className="flex items-start gap-3">
                          <div className="w-9 h-9 rounded-xl bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0 mt-0.5">
                            <Settings2 className="w-4 h-4" />
                          </div>
                          <div>
                            <h4 className="font-bold text-xs text-slate-900 dark:text-white uppercase tracking-wider">
                              Answer Format: {
                                group.fieldType === 'date' ? '📅 Calendar Date' :
                                group.fieldType === 'boolean' ? '🔘 Yes / No Switch' :
                                group.fieldType === 'number' ? `🔢 Number (${group.unit || 'Measurement'})` :
                                group.fieldType === 'textarea' ? '📝 Detailed Notes' :
                                group.fieldType === 'photo' ? '📷 Photo Upload' :
                                group.fieldType === 'digital_signature' ? '✍️ Digital Signature' :
                                group.fieldType === 'gps_location' ? '📍 GPS Location' :
                                '🔤 Short Text'
                              }
                            </h4>
                            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                              Auditors will answer this checkpoint using {
                                group.fieldType === 'date' ? 'a calendar date picker' :
                                group.fieldType === 'boolean' ? 'a Yes/No toggle switch' :
                                group.fieldType === 'number' ? 'a numeric measurement input' :
                                group.fieldType === 'textarea' ? 'a multi-line observation notes box' :
                                group.fieldType === 'photo' ? 'a camera photo capture' :
                                'a text input box'
                              } during site audits. You can convert this into a Dropdown with selectable choices anytime.
                            </p>
                          </div>
                        </div>

                        <button
                          onClick={() => {
                            const sectionTitle = group.section || 'Equipment Details';
                            const sectionKey = sectionTitle.toLowerCase().replace(/[^a-z0-9]/g, '_');
                            const moduleType = CATEGORY_TO_MODULE_MAP[activeTab] || 'RMU';
                            setConfiguringField({
                              category: activeTab,
                              moduleType: moduleType,
                              sectionKey: sectionKey,
                              sectionTitle: sectionTitle,
                              fieldKey: group.fieldKey,
                              fieldLabel: group.label,
                              fieldType: 'select', // pre-select dropdown conversion
                              unit: group.unit || '',
                              placeholder: group.placeholder || '',
                              isCustom: group.isCustom,
                              initialChoice: ''
                            });
                            setShowConfigureFieldModal(true);
                          }}
                          className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-xs transition-all flex items-center gap-1.5 shrink-0 cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" /> Convert to Dropdown List
                        </button>
                      </div>
                    )}

                    {/* NESTED SUB-QUESTIONS / FOLLOW-UP QUESTIONS SECTION */}
                    <div className="mt-6 pt-5 border-t border-slate-200 dark:border-slate-800 space-y-4">
                      <div className="flex items-center justify-between gap-3 bg-emerald-50/70 dark:bg-emerald-950/30 p-3.5 rounded-2xl border border-emerald-500/20 flex-wrap">
                        <div className="flex items-center gap-2">
                          <Layers className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                          <div>
                            <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800 dark:text-slate-200">
                              Follow-up Questions & Details ({(group.subQuestions || []).length})
                            </h4>
                            <p className="text-[11px] text-slate-500 dark:text-slate-400">
                              Extra questions or measurements answered under {group.label} (e.g. CT Ratio, Seal Status, Condition, etc.).
                            </p>
                          </div>
                        </div>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenAddQuestionModal(group.fieldKey, group.label, group.section);
                          }}
                          className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 shrink-0 cursor-pointer"
                          title={`Add a follow-up question under ${group.label}`}
                        >
                          <Plus className="w-3.5 h-3.5" /> + Add Follow-up Question
                        </button>
                      </div>

                      {(group.subQuestions || []).length === 0 ? (
                        <div className="p-4 text-center text-xs text-slate-500 dark:text-slate-500 italic bg-white dark:bg-slate-900/60 rounded-2xl border border-dashed border-slate-200 dark:border-slate-800">
                          No follow-up questions added under <strong className="text-slate-700 dark:text-slate-300">{group.label}</strong> yet. Click <strong className="text-emerald-600 dark:text-emerald-400">+ Add Follow-up Question</strong> above to add one (e.g. CT Ratio, CT Constant, etc.) right here!
                        </div>
                      ) : (
                        <div className="space-y-3 pl-2 sm:pl-4 border-l-2 border-emerald-500/40">
                          {(group.subQuestions || []).map((sub) => (
                            <div
                              key={sub.fieldKey}
                              id={`sub-field-card-${sub.fieldKey}`}
                              data-sub-field-key={sub.fieldKey}
                              className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-xs space-y-3"
                            >
                              {/* Sub-Question Header */}
                              <div className="flex items-center justify-between gap-3 flex-wrap">
                                <div className="flex items-center gap-2.5">
                                  {(() => {
                                    const subTheme = getFieldIconAndStyle(sub);
                                    const SubIcon = subTheme.icon;
                                    return (
                                      <div className={`w-7 h-7 rounded-xl ${subTheme.bgColor} ${subTheme.textColor} border ${subTheme.borderColor} font-bold text-xs flex items-center justify-center shrink-0`}>
                                        <SubIcon className="w-3.5 h-3.5" />
                                      </div>
                                    );
                                  })()}
                                  <div>
                                    <h5 className="font-bold text-xs text-slate-900 dark:text-white">
                                      {sub.label}
                                    </h5>
                                    <span className="text-[11px] text-slate-500">
                                      {sub.fieldType === 'select' || sub.fieldType === 'searchable_select' ? `Dropdown (${sub.items.length} choices)` : sub.fieldType}
                                    </span>
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5">
                                  <button
                                    onClick={() => {
                                      const sectionTitle = sub.section || group.section || 'Equipment Details';
                                      const sectionKey = sectionTitle.toLowerCase().replace(/[^a-z0-9]/g, '_');
                                      const moduleType = CATEGORY_TO_MODULE_MAP[activeTab] || 'RMU';
                                      setConfiguringField({
                                        category: activeTab,
                                        moduleType: moduleType,
                                        sectionKey: sectionKey,
                                        sectionTitle: sectionTitle,
                                        fieldKey: sub.fieldKey,
                                        fieldLabel: sub.label,
                                        fieldType: sub.fieldType,
                                        unit: sub.unit || '',
                                        placeholder: sub.placeholder || '',
                                        isCustom: sub.isCustom,
                                        parentFieldKey: sub.parentFieldKey || group.fieldKey,
                                        initialChoice: ''
                                      });
                                      setShowConfigureFieldModal(true);
                                    }}
                                    className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-emerald-50 dark:hover:bg-emerald-950 text-slate-700 dark:text-slate-300 text-xs font-semibold flex items-center gap-1 border border-slate-200 dark:border-slate-700 cursor-pointer"
                                  >
                                    <Edit2 className="w-3 h-3 text-emerald-600" /> Edit
                                  </button>
                                  <button
                                    onClick={() => promptDeleteField(sub.fieldKey, sub.label, sub.section)}
                                    className="p-1 text-slate-500 hover:text-rose-600 rounded-lg border border-slate-200 dark:border-slate-700 hover:bg-rose-50 cursor-pointer"
                                    title={`Delete Question "${sub.label}"`}
                                  >
                                    <Trash2 className="w-3 h-3" />
                                  </button>
                                </div>
                              </div>

                              {/* Sub-Question Choices if Dropdown */}
                              {(sub.fieldType === 'select' || sub.fieldType === 'searchable_select') && (
                                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                                  <form
                                    onSubmit={async (e) => {
                                      e.preventDefault();
                                      const val = (quickAddInputs[sub.fieldKey] || '').trim();
                                      if (!val) return;
                                      try {
                                        await htYardMasterDataService.saveMasterOption({
                                          category: activeTab,
                                          fieldKey: sub.fieldKey,
                                          optionValue: val,
                                          isActive: true
                                        });
                                        toast.success(`Added "${val}" to ${sub.label}!`);
                                        setQuickAddInputs(prev => ({ ...prev, [sub.fieldKey]: '' }));
                                        const data = await htYardMasterDataService.getMasterOptions(activeTab);
                                        setOptions(data);
                                      } catch (err: any) {
                                        toast.error('Failed to add option');
                                      }
                                    }}
                                    className="flex items-center gap-2 bg-slate-50 dark:bg-slate-800/60 p-1.5 rounded-xl border border-slate-200/80 dark:border-slate-700/80"
                                  >
                                    <input
                                      type="text"
                                      placeholder={`Type choice for ${sub.label} and hit Enter...`}
                                      value={quickAddInputs[sub.fieldKey] || ''}
                                      onChange={(e) => setQuickAddInputs(prev => ({ ...prev, [sub.fieldKey]: e.target.value }))}
                                      className="flex-1 bg-transparent px-2.5 py-1 text-xs font-semibold text-slate-900 dark:text-white focus:outline-none placeholder-slate-400"
                                    />
                                    <button
                                      type="submit"
                                      className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold transition-all shadow-2xs flex items-center gap-1 cursor-pointer"
                                    >
                                      <Plus className="w-3 h-3" /> Add Choice
                                    </button>
                                  </form>

                                  {/* Sub-question choices pills */}
                                  <div className="flex flex-wrap gap-1.5 pt-1">
                                    {sub.items.map((opt) => (
                                      <div
                                        key={opt.id}
                                        className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-200 rounded-lg text-xs font-medium border border-slate-200/80 dark:border-slate-700/80"
                                      >
                                        {inlineEditingId === opt.id ? (
                                          <input
                                            type="text"
                                            autoFocus
                                            value={inlineEditingValue}
                                            onChange={(e) => setInlineEditingValue(e.target.value)}
                                            onKeyDown={async (e) => {
                                              if (e.key === 'Enter') {
                                                if (!inlineEditingValue.trim()) return;
                                                await htYardMasterDataService.saveMasterOption({ ...opt, optionValue: inlineEditingValue.trim() });
                                                toast.success('Updated choice!');
                                                setInlineEditingId(null);
                                                const data = await htYardMasterDataService.getMasterOptions(activeTab);
                                                setOptions(data);
                                              } else if (e.key === 'Escape') {
                                                setInlineEditingId(null);
                                              }
                                            }}
                                            className="w-24 bg-white dark:bg-slate-900 px-1 py-0.5 text-xs font-bold rounded border border-emerald-500 focus:outline-none"
                                          />
                                        ) : (
                                          <span>{opt.optionValue}</span>
                                        )}

                                        <button
                                          onClick={() => {
                                            if (inlineEditingId === opt.id) {
                                              setInlineEditingId(null);
                                            } else {
                                              setInlineEditingId(opt.id);
                                              setInlineEditingValue(opt.optionValue);
                                            }
                                          }}
                                          className="text-slate-500 hover:text-emerald-600 cursor-pointer"
                                        >
                                          <Edit2 className="w-3 h-3" />
                                        </button>
                                        <button
                                          onClick={() => promptDeleteOption(opt.id, opt.optionValue)}
                                          className="text-slate-500 hover:text-rose-600 cursor-pointer"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                        </button>
                                      </div>
                                    ))}
                                  </div>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}
                </div>
              );
            })
          )}
        </div>
      ) : (
        /* Flat List View Grouped by Section Headers */
        <div className="overflow-x-auto rounded-3xl border border-slate-200 dark:border-slate-800 shadow-xs bg-white dark:bg-slate-900">
          <table className="w-full text-left text-sm whitespace-nowrap">
            <thead>
              <tr className="bg-slate-50 dark:bg-slate-900/80 border-b border-slate-200 dark:border-slate-800">
                <th className="px-6 py-4 font-bold text-slate-700 dark:text-slate-300">Option Value / Choice</th>
                <th className="px-4 py-4 font-bold text-slate-700 dark:text-slate-300">Category</th>
                <th className="px-4 py-4 font-bold text-slate-700 dark:text-slate-300">Status</th>
                <th className="px-4 py-4 font-bold text-slate-700 dark:text-slate-300">Updated History</th>
                <th className="px-6 py-4 font-bold text-slate-700 dark:text-slate-300 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {groupedFields
                .filter(g => g.items.length > 0)
                .map((group) => (
                  <React.Fragment key={group.fieldKey}>
                    {/* Section Header Row for Target Field */}
                    <tr className="bg-slate-100/90 dark:bg-slate-800/90 border-y border-slate-200 dark:border-slate-800">
                      <td colSpan={5} className="px-6 py-3">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2 font-extrabold text-slate-900 dark:text-white text-xs flex-wrap">
                            {(() => {
                              const tblTheme = getFieldIconAndStyle(group);
                              const TblIcon = tblTheme.icon;
                              return <TblIcon className={`w-4 h-4 ${tblTheme.textColor} shrink-0`} />;
                            })()}
                            <span>{group.label}</span>
                            <code className="text-[11px] text-slate-500 font-mono bg-white dark:bg-slate-900 px-1.5 py-0.5 rounded border border-slate-200/60 dark:border-slate-700/60">
                              #{group.fieldKey}
                            </code>
                            {group.section && (
                              <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-blue-50 text-blue-700 dark:bg-blue-950/50 dark:text-blue-300 border border-blue-200/60 dark:border-blue-800/40">
                                📑 {group.section}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              onClick={() => {
                                const sectionTitle = group.section || 'Equipment Details';
                                const sectionKey = sectionTitle.toLowerCase().replace(/[^a-z0-9]/g, '_');
                                const moduleType = CATEGORY_TO_MODULE_MAP[activeTab] || 'RMU';
                                setConfiguringField({
                                  category: activeTab,
                                  moduleType: moduleType,
                                  sectionKey: sectionKey,
                                  sectionTitle: sectionTitle,
                                  fieldKey: group.fieldKey,
                                  fieldLabel: group.label,
                                  fieldType: group.fieldType,
                                  unit: group.unit || '',
                                  placeholder: group.placeholder || '',
                                  isCustom: group.isCustom,
                                  initialChoice: ''
                                });
                                setShowConfigureFieldModal(true);
                              }}
                              className="px-2.5 py-1 rounded-xl text-xs font-bold text-slate-700 hover:text-emerald-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center gap-1 shadow-2xs cursor-pointer"
                              title="Edit Field Settings"
                            >
                              <Edit2 className="w-3 h-3 text-emerald-600" /> Edit Field
                            </button>
                            <button
                              onClick={() => handleOpenDuplicateModal(group)}
                              className="px-2.5 py-1 rounded-xl text-xs font-bold text-slate-700 hover:text-emerald-700 dark:text-slate-300 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center gap-1 shadow-2xs cursor-pointer"
                              title="Duplicate question structure"
                            >
                              <Copy className="w-3 h-3 text-emerald-600" /> Duplicate
                            </button>
                            <button
                              onClick={() => promptDeleteField(group.fieldKey, group.label, group.section)}
                              className="p-1 rounded-xl text-slate-500 hover:text-rose-600 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 hover:border-rose-200 transition-colors cursor-pointer"
                              title={`Delete Field "${group.label}"`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                            <span className="text-[11px] font-bold text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/60 px-2.5 py-0.5 rounded-full border border-emerald-200/60 dark:border-emerald-800/40">
                              {group.items.length} choices
                            </span>
                          </div>
                        </div>
                      </td>
                    </tr>

                    {/* Choice Item Rows */}
                    {group.items.map((opt) => (
                      <tr key={opt.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/50 transition-colors">
                        <td className="px-6 py-3.5 pl-10">
                          <div className="font-semibold text-slate-900 dark:text-white">{opt.optionValue}</div>
                        </td>
                        <td className="px-4 py-3.5">
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-pink-50 text-pink-600 dark:bg-pink-950/40 dark:text-pink-400">
                            {opt.category}
                          </span>
                        </td>
                        <td className="px-4 py-3.5">
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800">
                            Active
                          </span>
                        </td>
                        <td className="px-4 py-3.5">
                          <div className="text-xs text-slate-600 dark:text-slate-400">
                            <span className="font-semibold text-slate-800 dark:text-slate-200 block">
                              {opt.updatedAt ? new Date(opt.updatedAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : '29 Jul 2026'}
                            </span>
                            <span className="text-[11px] text-slate-500">by {opt.updatedBy || 'System Admin'}</span>
                          </div>
                        </td>
                        <td className="px-6 py-3.5 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <button
                              onClick={() => {
                                setEditingOption(opt);
                                setIsCustomKey(false);
                                setShowAddModal(true);
                              }}
                              className="p-1.5 text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                              title="Edit Option"
                            >
                              <Edit2 className="w-4 h-4" />
                            </button>
                            <button
                              onClick={() => handleDelete(opt.id)}
                              className="p-1.5 text-slate-500 hover:text-red-600 dark:hover:text-red-400 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                              title="Delete Option"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </React.Fragment>
                ))}
            </tbody>
          </table>
        </div>
      )}

      {/* VIEW / EDIT / MANAGE CHOICES MODAL */}
      {activeViewingGroup && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-2xl w-full shadow-2xl space-y-4 max-h-[85vh] flex flex-col">
            
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4">
              <div>
                <h2 className="text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <Box className="w-5 h-5 text-emerald-600" />
                  {activeViewingGroup.label}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-mono">
                  Category: {activeViewingGroup.category} • fieldKey: {activeViewingGroup.fieldKey} • ({activeViewingGroup.items.length} choices)
                </p>
              </div>
              <button
                onClick={() => setViewingTargetKey(null)}
                className="p-1.5 text-slate-500 hover:text-slate-700 dark:hover:text-white rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Quick Add Bar & Excel Upload */}
            <div className="space-y-2.5 bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-2xl border border-slate-200 dark:border-slate-700">
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder={`Type new choice for ${activeViewingGroup.fieldKey}...`}
                  value={quickAddValue}
                  onChange={(e) => setQuickAddValue(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleQuickAddChoice(activeViewingGroup.fieldKey);
                    }
                  }}
                  className="flex-1 px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:outline-none focus:ring-2 focus:ring-emerald-500/20"
                />
                <button
                  onClick={() => handleQuickAddChoice(activeViewingGroup.fieldKey)}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-xs transition-all flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Choice
                </button>
              </div>

              {/* Excel Bulk Upload & Download Template Option */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/80 dark:border-slate-700/80">
                <div className="flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400 font-medium">
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
                  <span>Have multiple choices? Upload via Excel:</span>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    ref={choiceFileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    onChange={(e) => handleUploadChoiceExcel(e, activeViewingGroup)}
                  />

                  <button
                    type="button"
                    onClick={() => handleDownloadChoiceTemplate(activeViewingGroup)}
                    className="px-2.5 py-1.5 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-xl text-[11px] font-bold transition-all flex items-center gap-1 cursor-pointer shadow-2xs"
                    title="Download pre-formatted Excel template for this field"
                  >
                    <Download className="w-3 h-3 text-indigo-600 dark:text-indigo-400" /> Download Excel Template
                  </button>

                  <button
                    type="button"
                    disabled={isUploadingChoiceExcel}
                    onClick={() => choiceFileInputRef.current?.click()}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-[11px] font-bold transition-all flex items-center gap-1.5 cursor-pointer shadow-xs"
                  >
                    {isUploadingChoiceExcel ? (
                      <>
                        <RefreshCw className="w-3 h-3 animate-spin" /> Importing...
                      </>
                    ) : (
                      <>
                        <Upload className="w-3 h-3" /> Upload Excel Sheet (.xlsx)
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

            {/* Modal Search */}
            <div className="relative">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-500" />
              <input
                type="text"
                placeholder="Filter choices list..."
                value={listModalSearch}
                onChange={(e) => setListModalSearch(e.target.value)}
                className="w-full pl-9 pr-4 py-1.5 border border-slate-200 dark:border-slate-700 rounded-xl text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none focus:ring-1 focus:ring-emerald-500"
              />
            </div>

            {/* List Body with Inline Edit & Delete */}
            <div className="flex-1 overflow-y-auto pr-1 space-y-2 max-h-[50vh]">
              {activeViewingGroup.items
                .filter(i => i.optionValue.toLowerCase().includes(listModalSearch.toLowerCase()))
                .map((item, idx) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between p-3 rounded-xl border border-slate-100 dark:border-slate-800/80 bg-slate-50/50 dark:bg-slate-800/40 hover:bg-slate-100/60 dark:hover:bg-slate-800/80 transition-colors"
                  >
                    {inlineEditingId === item.id ? (
                      <div className="flex items-center gap-2 flex-1">
                        <span className="text-xs font-bold text-slate-500 w-6 text-center">{idx + 1}.</span>
                        <input
                          type="text"
                          value={inlineEditingValue}
                          onChange={(e) => setInlineEditingValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              handleInlineSave(item);
                            }
                          }}
                          className="flex-1 px-3 py-1.5 text-xs font-semibold border border-emerald-500 rounded-lg bg-white dark:bg-slate-900 text-slate-900 dark:text-white focus:outline-none"
                        />
                        <button
                          onClick={() => handleInlineSave(item)}
                          className="px-3 py-1 text-xs bg-emerald-600 text-white rounded-lg font-bold flex items-center gap-1"
                        >
                          <Check className="w-3 h-3" /> Save
                        </button>
                        <button
                          onClick={() => setInlineEditingId(null)}
                          className="px-2.5 py-1 text-xs bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-lg"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-3">
                          <span className="text-xs font-bold text-slate-500 w-6 text-center">{idx + 1}.</span>
                          <span className="text-sm font-semibold text-slate-900 dark:text-white">{item.optionValue}</span>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => {
                              setInlineEditingId(item.id);
                              setInlineEditingValue(item.optionValue);
                            }}
                            className="p-1.5 text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 rounded-lg hover:bg-white dark:hover:bg-slate-700 transition-colors"
                            title="Edit choice value"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => promptDeleteOption(item.id, item.optionValue)}
                            className="p-1.5 text-slate-500 hover:text-red-600 dark:hover:text-red-400 rounded-lg hover:bg-white dark:hover:bg-slate-700 transition-colors cursor-pointer"
                            title="Remove choice"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                ))}
            </div>

            {/* Modal Footer */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex justify-end">
              <button
                onClick={() => setViewingTargetKey(null)}
                className="px-5 py-2 text-xs font-bold bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CREATE NEW CATEGORY MODAL */}
      {showAddCategoryModal && (
        <div ref={showAddCategoryModalDialogRef} className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <Plus className="w-5 h-5 text-indigo-600" />
                Add New Master Category
              </h2>
              <button onClick={() => setShowAddCategoryModal(false)} className="text-slate-500 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateCategory} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  New Category Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. DG Set Master Data, VCB Panel, UPS System"
                  value={newCategoryName}
                  onChange={(e) => setNewCategoryName(e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600"
                />
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowAddCategoryModal(false)}
                  className="px-4 py-2 text-sm font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-bold bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl shadow-sm transition-all"
                >
                  Create Category
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CREATE QUESTION / FIELD MODAL (100% User-Friendly) */}
      {showAddTargetModal && (
        <div ref={showAddTargetModalDialogRef} className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-in fade-in duration-150">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-lg w-full shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Tag className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                  {parentFieldLabel ? `Add Sub-Question to "${parentFieldLabel}"` : 'Add New Question / Checkpoint'}
                </h2>
                <div className="flex items-center gap-2 mt-1 flex-wrap">
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Category: <strong className="text-emerald-600 dark:text-emerald-400">{activeTab}</strong>
                  </span>
                  {parentFieldLabel && (
                    <span className="bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 rounded-lg border border-emerald-200 dark:border-emerald-800 text-[11px] font-bold flex items-center gap-1">
                      ↳ Nested inside: {parentFieldLabel}
                    </span>
                  )}
                </div>
              </div>
              <button 
                onClick={handleCloseAddTargetModal} 
                className="p-1 text-slate-500 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateNewTargetField} autoComplete="off" className="space-y-4">
              {/* Question Name */}
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-bold text-slate-800 dark:text-slate-200">
                    Question / Checkpoint Name <span className="text-rose-500">*</span>
                  </label>
                  <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800">
                    Auto-assigned #{suggestedSerialNum}
                  </span>
                </div>
                <input
                  type="text"
                  required
                  autoFocus
                  autoComplete="off"
                  placeholder={`e.g. ${suggestedSerialNum}. CT Ratio, ${suggestedSerialNum}. BESCOM Seal Condition...`}
                  value={newTargetLabel}
                  onChange={(e) => setNewTargetLabel(e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 font-medium"
                />
                <p className="text-[11px] text-slate-500 mt-1">
                  Serial number is auto-assigned (e.g. <strong className="text-slate-600 dark:text-slate-300">{suggestedSerialNum}.</strong>). You can edit or change the number anytime to reorder questions.
                </p>
              </div>

              {/* Section / Group Selection */}
              <div>
                <label className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                  Section / Group
                </label>
                {newTargetParentKey ? (
                  <div className="px-3.5 py-2.5 bg-slate-100 dark:bg-slate-800/80 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-sm font-medium flex items-center justify-between">
                    <span>{newTargetSection}</span>
                    <span className="text-[11px] text-emerald-700 dark:text-emerald-300 font-bold bg-emerald-50 dark:bg-emerald-950/60 px-2 py-0.5 rounded-md border border-emerald-200 dark:border-emerald-800">
                      Inherited from {parentFieldLabel || 'Parent'}
                    </span>
                  </div>
                ) : (
                  <>
                    <input
                      type="text"
                      autoComplete="off"
                      list="target-section-suggestions"
                      placeholder="e.g. Equipment Accessories, Equipment Details..."
                      value={newTargetSection}
                      onChange={(e) => setNewTargetSection(e.target.value)}
                      className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                    />
                    <datalist id="target-section-suggestions">
                      {availableSections.map(s => <option key={s} value={s} />)}
                    </datalist>
                    <p className="text-[11px] text-slate-500 mt-1">
                      Which section on the audit form this question belongs to.
                    </p>
                  </>
                )}
              </div>

              {/* How Auditors Will Answer (Input Type) */}
              <div>
                <label className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                  How should auditors answer this question? <span className="text-rose-500">*</span>
                </label>
                <select
                  value={newTargetType}
                  onChange={(e) => setNewTargetType(e.target.value as HTFieldType)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 cursor-pointer"
                >
                  <option value="select">📋 Dropdown List (Select from options / choices)</option>
                  <option value="boolean">🔘 Yes / No / Done (Toggle Switch)</option>
                  <option value="text">🔤 Short Text (Single-line typing)</option>
                  <option value="number">🔢 Number / Rating (Measurement with unit)</option>
                  <option value="textarea">📝 Detailed Notes / Observations</option>
                  <option value="date">📅 Date (DD/MM/YYYY Calendar Picker)</option>
                  <option value="time">⏰ Time Picker (HH:MM)</option>
                  <option value="datetime">📅⏰ Date & Time (DD/MM/YYYY HH:MM)</option>
                  <option value="photo">📷 Photo Capture & Upload</option>
                  <option value="digital_signature">✍️ Digital Signature</option>
                  <option value="gps_location">📍 GPS Location (Auto-capture coordinates)</option>
                </select>
              </div>

              {/* If Dropdown chosen, enter choices */}
              {(newTargetType === 'select' || newTargetType === 'searchable_select') && (
                <div className="p-3.5 bg-emerald-50/60 dark:bg-emerald-950/40 rounded-2xl border border-emerald-200 dark:border-emerald-800/60 space-y-1.5">
                  <label className="block text-xs font-bold text-emerald-900 dark:text-emerald-200">
                    Dropdown Choices / Options
                  </label>
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-400">
                    Enter the choices separated by commas:
                  </p>
                  <textarea
                    rows={2}
                    placeholder="e.g. 600/5, 400/5, 800/5, 500/5, 1600/5, Not Applicable"
                    value={newTargetChoices}
                    onChange={(e) => setNewTargetChoices(e.target.value)}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:ring-2 focus:ring-emerald-500/30 focus:outline-none"
                  />
                  <p className="text-[11px] text-emerald-600/80 dark:text-emerald-400/80 italic">
                    💡 You can also add, edit, or delete choices anytime later right on the question card.
                  </p>
                </div>
              )}

              {/* Unit & Placeholder Hint */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                    Measurement Unit (Optional)
                  </label>
                  <input
                    type="text"
                    autoComplete="off"
                    placeholder="e.g. A, kVA, kV, mm, °C, bar"
                    value={newTargetUnit}
                    onChange={(e) => setNewTargetUnit(e.target.value)}
                    className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                    Placeholder Hint (Optional)
                  </label>
                  <input
                    type="text"
                    autoComplete="off"
                    placeholder="e.g. Select ratio..."
                    value={newTargetPlaceholder}
                    onChange={(e) => setNewTargetPlaceholder(e.target.value)}
                    className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                  />
                </div>
              </div>

              {/* Collapsible Advanced Settings for Technical Keys */}
              {newTargetParentKey ? (
                <div className="p-3 bg-emerald-50/60 dark:bg-emerald-950/40 rounded-xl border border-emerald-200/60 dark:border-emerald-800/60 text-xs text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                  <Layers className="w-4 h-4 text-emerald-600 shrink-0" />
                  <span>Follow-up question identifier will be auto-generated with unique <code>sub_</code> prefix and safely linked under <strong>{parentFieldLabel}</strong>.</span>
                </div>
              ) : (
                <details className="group pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                  <summary className="cursor-pointer font-bold text-slate-500 hover:text-slate-600 dark:hover:text-slate-300 flex items-center gap-1.5 select-none py-1">
                    <span>⚙️ Advanced Settings (System Key)</span>
                  </summary>
                  <div className="mt-2.5 p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200/60 dark:border-slate-700/60 space-y-1">
                    <label className="block text-[11px] font-semibold text-slate-600 dark:text-slate-400">
                      System Identifier (Auto-generated)
                    </label>
                    <input
                      type="text"
                      autoComplete="off"
                      placeholder="Auto-generated from question name"
                      value={newTargetKey}
                      onChange={(e) => setNewTargetKey(e.target.value)}
                      className="w-full px-3 py-1.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-900 text-slate-700 dark:text-slate-300 rounded-lg text-xs font-mono focus:outline-none"
                    />
                    <p className="text-[11px] text-slate-500">
                      Used internally by the database and PDF generator.
                    </p>
                  </div>
                </details>
              )}

              <div className="flex justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={handleCloseAddTargetModal}
                  className="px-4 py-2 text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-4 h-4" /> {parentFieldLabel ? 'Save Sub-Question & Choices' : 'Save Question & Choices'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT QUESTION / FIELD SETTINGS MODAL (100% User-Friendly) */}
      {showConfigureFieldModal && configuringField && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-in fade-in duration-150">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-lg w-full shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Settings2 className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                  Edit Question: {configuringField.fieldLabel}
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Category: <span className="font-bold text-emerald-600 dark:text-emerald-400">{configuringField.category}</span>
                </p>
              </div>
              <button 
                onClick={() => { setShowConfigureFieldModal(false); setConfiguringField(null); }} 
                className="p-1 text-slate-500 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveFieldConfiguration} className="space-y-4">
              {/* Question Name */}
              <div>
                <label className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                  Question / Checkpoint Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. CT Ratio, Manufacturer Name, Breaker Make..."
                  value={configuringField.fieldLabel}
                  onChange={(e) => setConfiguringField({ ...configuringField, fieldLabel: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 font-semibold"
                />
              </div>

              {/* Section Selection */}
              <div>
                <label className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                  Section / Group Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Equipment Accessories, Equipment Details..."
                  value={configuringField.sectionTitle || ''}
                  onChange={(e) => setConfiguringField({ ...configuringField, sectionTitle: e.target.value })}
                  list="field-sections-datalist"
                  className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                />
                <datalist id="field-sections-datalist">
                  {availableSections.map(sec => (
                    <option key={sec} value={sec} />
                  ))}
                </datalist>
              </div>

              {/* Answer Type Selection */}
              <div>
                <label className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                  How should auditors answer this question? <span className="text-rose-500">*</span>
                </label>
                <select
                  value={configuringField.fieldType}
                  onChange={(e) => setConfiguringField({ ...configuringField, fieldType: e.target.value as HTFieldType })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 cursor-pointer"
                >
                  <option value="select">📋 Dropdown List (Select from options / choices)</option>
                  <option value="boolean">🔘 Yes / No / Done (Toggle Switch)</option>
                  <option value="text">🔤 Short Text (Single-line typing)</option>
                  <option value="number">🔢 Number / Rating (Measurement with unit)</option>
                  <option value="textarea">📝 Detailed Notes / Observations</option>
                  <option value="date">📅 Date (DD/MM/YYYY Calendar Picker)</option>
                  <option value="time">⏰ Time Picker (HH:MM)</option>
                  <option value="datetime">📅⏰ Date & Time (DD/MM/YYYY HH:MM)</option>
                  <option value="photo">📷 Photo Capture & Upload</option>
                  <option value="digital_signature">✍️ Digital Signature</option>
                  <option value="gps_location">📍 GPS Location (Auto-capture coordinates)</option>
                </select>
              </div>

              {/* If Dropdown, add new choices */}
              {(configuringField.fieldType === 'select' || configuringField.fieldType === 'searchable_select') && (
                <div className="p-3.5 bg-emerald-50/60 dark:bg-emerald-950/40 rounded-2xl border border-emerald-200 dark:border-emerald-800/60 space-y-1.5">
                  <label className="block text-xs font-bold text-emerald-900 dark:text-emerald-200">
                    Add New Dropdown Choices
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. 100/5, 200/5, 400/5 (Comma-separated)"
                    value={configuringField.initialChoice || ''}
                    onChange={(e) => setConfiguringField({ ...configuringField, initialChoice: e.target.value })}
                    className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-emerald-300 dark:border-emerald-700 text-slate-900 dark:text-white rounded-xl text-xs focus:ring-2 focus:ring-emerald-500/20 focus:outline-none"
                  />
                </div>
              )}

              {/* Unit & Placeholder */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                    Measurement Unit (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. A, kVA, kV, mm, °C"
                    value={configuringField.unit || ''}
                    onChange={(e) => setConfiguringField({ ...configuringField, unit: e.target.value })}
                    className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                    Placeholder Hint (Optional)
                  </label>
                  <input
                    type="text"
                    placeholder="e.g. Select ratio..."
                    value={configuringField.placeholder || ''}
                    onChange={(e) => setConfiguringField({ ...configuringField, placeholder: e.target.value })}
                    className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                  />
                </div>
              </div>

              {/* Advanced System Info */}
              <details className="group pt-2 border-t border-slate-100 dark:border-slate-800 text-xs">
                <summary className="cursor-pointer font-bold text-slate-500 hover:text-slate-600 dark:hover:text-slate-300 flex items-center gap-1.5 select-none py-1">
                  <span>⚙️ Advanced (System Key: {configuringField.fieldKey})</span>
                </summary>
                <div className="mt-2 p-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200/60 dark:border-slate-700/60 text-xs text-slate-500">
                  Technical Key: <code className="font-mono font-bold text-emerald-600 dark:text-emerald-400">{configuringField.fieldKey}</code>
                </div>
              </details>

              <div className="flex items-center justify-between gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => {
                    const fKey = configuringField.fieldKey;
                    const fLabel = configuringField.fieldLabel;
                    const fSec = configuringField.sectionTitle;
                    setShowConfigureFieldModal(false);
                    promptDeleteField(fKey, fLabel, fSec);
                  }}
                  className="px-3.5 py-2 text-xs font-bold text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/50 rounded-xl transition-colors flex items-center gap-1.5 cursor-pointer border border-rose-200/80 dark:border-rose-900/60"
                  title="Delete this entire question & all choices"
                >
                  <Trash2 className="w-4 h-4" /> Delete Question
                </button>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => { setShowConfigureFieldModal(false); setConfiguringField(null); }}
                    className="px-4 py-2 text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="px-4 py-2 text-xs font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl shadow-sm transition-all flex items-center gap-1.5 cursor-pointer"
                  >
                    <Check className="w-4 h-4" /> Save Changes
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADD / EDIT SINGLE OPTION MODAL */}
      {showAddModal && (
        <div ref={showAddModalDialogRef} className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <h2 className="text-lg font-bold text-slate-900 dark:text-white">
              {editingOption.id ? 'Edit Master Option' : `Add New Option to ${activeTab}`}
            </h2>
            <form onSubmit={handleSave} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Option Choice Value *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. ABB, 1 R 3Core 400 Sq. mm, Provided..."
                  value={editingOption.optionValue || ''}
                  onChange={(e) => setEditingOption({ ...editingOption, optionValue: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Target Field (Which Audit Input?) *
                </label>
                {!isCustomKey ? (
                  <select
                    value={editingOption.fieldKey || ''}
                    onChange={(e) => {
                      if (e.target.value === '__custom__') {
                        setIsCustomKey(true);
                        setEditingOption({ ...editingOption, fieldKey: '' });
                      } else {
                        setEditingOption({ ...editingOption, fieldKey: e.target.value });
                      }
                    }}
                    className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                  >
                    {availableSections.map(sec => (
                      <optgroup key={sec} label={`📁 ${sec}`}>
                        {availableFieldTargets
                          .filter(t => t.section === sec)
                          .map(t => (
                            <option key={t.key} value={t.key}>
                              {t.label}
                            </option>
                          ))}
                      </optgroup>
                    ))}
                    {availableFieldTargets.filter(t => !t.section).length > 0 && (
                      <optgroup label="📁 Other Fields">
                        {availableFieldTargets
                          .filter(t => !t.section)
                          .map(t => (
                            <option key={t.key} value={t.key}>
                              {t.label}
                            </option>
                          ))}
                      </optgroup>
                    )}
                    <option value="__custom__">+ Enter Custom Field Key...</option>
                  </select>
                ) : (
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required
                      placeholder="Enter custom fieldKey (e.g. custom_field_1)"
                      value={editingOption.fieldKey || ''}
                      onChange={(e) => setEditingOption({ ...editingOption, fieldKey: e.target.value })}
                      className="flex-1 px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setIsCustomKey(false);
                        setEditingOption({ ...editingOption, fieldKey: availableFieldTargets[0]?.key || 'mfr_name' });
                      }}
                      className="px-3 py-2 text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 border border-slate-200 dark:border-slate-700 rounded-xl"
                    >
                      Select List
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1">
                  Vendor Scope (Optional)
                </label>
                <input
                  type="text"
                  placeholder="Leave blank for all vendors"
                  value={editingOption.manufacturer || ''}
                  onChange={(e) => setEditingOption({ ...editingOption, manufacturer: e.target.value })}
                  className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                />
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-slate-100 dark:border-slate-800 mt-6">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="px-4 py-2 text-sm font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl shadow-sm transition-all"
                >
                  Save Option
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* DUPLICATE QUESTION / REPEATABILITY MODAL */}
      {showDuplicateModal && duplicatingGroup && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-in fade-in duration-150">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-lg w-full shadow-2xl space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                  <Copy className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
                  Duplicate Question / Structure
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Source: <strong className="text-slate-800 dark:text-slate-200">{duplicatingGroup.label}</strong> ({activeTab})
                </p>
              </div>
              <button 
                onClick={() => { setShowDuplicateModal(false); setDuplicatingGroup(null); }} 
                className="p-1 text-slate-500 hover:text-slate-600 dark:hover:text-slate-200 rounded-xl transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmDuplicate} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                  New Question / Checkpoint Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  placeholder="e.g. Fire Extinguisher 2 Details, Transformer 2 Details..."
                  value={duplicateLabel}
                  onChange={(e) => setDuplicateLabel(e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 font-semibold"
                />
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-800 dark:text-slate-200 mb-1">
                  Target Section / Stage
                </label>
                <input
                  type="text"
                  list="duplicate-section-suggestions"
                  placeholder="e.g. Stage 1: Yard Infrastructure & Environment..."
                  value={duplicateSection}
                  onChange={(e) => setDuplicateSection(e.target.value)}
                  className="w-full px-3.5 py-2.5 border border-slate-300 dark:border-slate-700 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-sm focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                />
                <datalist id="duplicate-section-suggestions">
                  {availableSections.map(s => <option key={s} value={s} />)}
                </datalist>
              </div>

              <div className="p-3.5 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200/80 dark:border-slate-700/80 space-y-2.5">
                <div className="text-xs font-extrabold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-emerald-600" />
                  What to include in duplicate:
                </div>

                <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 font-medium cursor-pointer">
                  <input
                    type="checkbox"
                    checked={duplicateIncludeChoices}
                    onChange={(e) => setDuplicateIncludeChoices(e.target.checked)}
                    className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500"
                  />
                  <span>
                    Copy all <strong>{(duplicatingGroup.items || []).length} choices</strong> {(duplicatingGroup.items || []).length > 0 ? `(${duplicatingGroup.items.slice(0, 3).map((i: any) => i.optionValue).join(', ')}${duplicatingGroup.items.length > 3 ? '...' : ''})` : ''}
                  </span>
                </label>

                {(duplicatingGroup.subQuestions || []).length > 0 && (
                  <label className="flex items-center gap-2.5 text-xs text-slate-700 dark:text-slate-300 font-medium cursor-pointer">
                    <input
                      type="checkbox"
                      checked={duplicateIncludeSubQuestions}
                      onChange={(e) => setDuplicateIncludeSubQuestions(e.target.checked)}
                      className="w-4 h-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500"
                    />
                    <span>
                      Copy all <strong>{duplicatingGroup.subQuestions.length} follow-up sub-questions</strong> ({duplicatingGroup.subQuestions.map((s: any) => s.label).join(', ')})
                    </span>
                  </label>
                )}
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => { setShowDuplicateModal(false); setDuplicatingGroup(null); }}
                  className="px-4 py-2 text-xs font-bold text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isDuplicating || !duplicateLabel.trim()}
                  className="px-5 py-2 text-xs font-bold bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white rounded-xl shadow-sm transition-all flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {isDuplicating ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" /> Duplicating...
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" /> Duplicate Question
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* TEMPLATE INFO & PRE-FILLED REFERENCE POP-UP MODAL */}
      {showTemplateInfoModal && (
        <div ref={showTemplateInfoModalDialogRef} className="fixed inset-0 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-3xl w-full shadow-2xl max-h-[90vh] flex flex-col">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4 shrink-0">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-indigo-50 dark:bg-indigo-950/60 rounded-2xl text-indigo-600 dark:text-indigo-400">
                  <BookOpen className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-xl font-extrabold text-slate-900 dark:text-white">
                    HT Master Data Upload Template Guide
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Read column formatting rules and inspect pre-filled system reference data before downloading.
                  </p>
                </div>
              </div>
              <button onClick={() => setShowTemplateInfoModal(false)} className="text-slate-500 hover:text-slate-600">
                <X className="w-6 h-6" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="flex-1 overflow-y-auto py-4 space-y-6 pr-1">
              {/* Step 1: Column Rules */}
              <div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-500 mb-3 flex items-center gap-2">
                  <Tag className="w-4 h-4 text-emerald-500" /> 1. Column Formatting Rules
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-2xl border border-slate-200/80 dark:border-slate-700/80">
                    <span className="text-xs font-extrabold text-emerald-600 dark:text-emerald-400 block mb-1">
                      Category (Required)
                    </span>
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      Equipment category name. Must match valid categories like <code className="font-bold bg-white dark:bg-slate-900 px-1 rounded">RMUMD</code>, <code className="font-bold bg-white dark:bg-slate-900 px-1 rounded">TRMaster Data</code>, etc.
                    </p>
                  </div>
                  <div className="bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-2xl border border-slate-200/80 dark:border-slate-700/80">
                    <span className="text-xs font-extrabold text-indigo-600 dark:text-indigo-400 block mb-1">
                      Target Field Name (Required)
                    </span>
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      Exact title of form target field, e.g. <code className="font-bold bg-white dark:bg-slate-900 px-1 rounded">Manufacturer Name</code>, <code className="font-bold bg-white dark:bg-slate-900 px-1 rounded">Capacity</code>.
                    </p>
                  </div>
                  <div className="bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-2xl border border-slate-200/80 dark:border-slate-700/80">
                    <span className="text-xs font-extrabold text-amber-600 dark:text-amber-400 block mb-1">
                      Dropdown Choice Value (Required)
                    </span>
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      The actual text choice option to add into the dropdown (e.g. <code className="font-bold bg-white dark:bg-slate-900 px-1 rounded">ABB India Ltd</code>, <code className="font-bold bg-white dark:bg-slate-900 px-1 rounded">1000 KVA</code>).
                    </p>
                  </div>
                  <div className="bg-slate-50 dark:bg-slate-800/60 p-3.5 rounded-2xl border border-slate-200/80 dark:border-slate-700/80">
                    <span className="text-xs font-extrabold text-slate-500 block mb-1">
                      Manufacturer Scope (Optional)
                    </span>
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                      Leave blank for all vendors, or specify vendor name if choice is vendor-specific.
                    </p>
                  </div>
                </div>
              </div>

              {/* Step 2: Live Available System Data Reference */}
              <div>
                <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-500 mb-3 flex items-center gap-2">
                  <Layers className="w-4 h-4 text-indigo-500" /> 2. Pre-Filled Available Categories & Target Fields
                </h3>
                <div className="border border-slate-200 dark:border-slate-800 rounded-2xl overflow-hidden max-h-60 overflow-y-auto">
                  <table className="w-full text-left text-xs whitespace-nowrap">
                    <thead className="bg-slate-100 dark:bg-slate-800 font-bold text-slate-700 dark:text-slate-300 sticky top-0">
                      <tr>
                        <th className="p-3">Category</th>
                        <th className="p-3">Target Field Title</th>
                        <th className="p-3">Internal Field Key</th>
                        <th className="p-3">Current Choice Count</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {categories.flatMap((cat) => {
                        const targets = fieldTargetsMap[cat] || INITIAL_FIELD_TARGETS_MAP[cat] || [];
                        return targets.map((t) => {
                          const count = options.filter((o) => o.category === cat && o.fieldKey === t.key).length;
                          return (
                            <tr key={`${cat}-${t.key}`} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                              <td className="p-3 font-bold text-pink-600 dark:text-pink-400">{cat}</td>
                              <td className="p-3 font-semibold text-slate-900 dark:text-white">{t.label}</td>
                              <td className="p-3 font-mono text-slate-500 text-[11px]">{t.key}</td>
                              <td className="p-3 text-slate-500 font-bold">{count} choices</td>
                            </tr>
                          );
                        });
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            {/* Modal Actions Footer */}
            <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <button
                onClick={() => setShowTemplateInfoModal(false)}
                className="px-5 py-2.5 font-bold text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-2xl transition-colors"
              >
                Close
              </button>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    downloadBulkTemplate();
                    setShowTemplateInfoModal(false);
                  }}
                  className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold rounded-2xl text-xs shadow-md transition-all flex items-center gap-2"
                >
                  <Download className="w-4 h-4" /> Download Excel Template (.XLSX)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* BULK UPLOAD FILE SELECTION MODAL */}
      {showBulkUploadModal && (
        <div ref={showBulkUploadModalDialogRef} className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-lg w-full shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <h2 className="text-lg font-bold text-slate-900 dark:text-white flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-indigo-600" />
                Bulk Upload Master Data
              </h2>
              <button onClick={() => setShowBulkUploadModal(false)} className="text-slate-500 hover:text-slate-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-4">
              <div className="bg-indigo-50/70 dark:bg-indigo-950/40 p-4 rounded-2xl border border-indigo-100 dark:border-indigo-900/50 text-xs text-indigo-900 dark:text-indigo-200">
                <p className="font-bold flex items-center gap-1.5 mb-1">
                  <Download className="w-4 h-4 text-indigo-600" /> Step 1: Download Standard Multi-Sheet Template
                </p>
                <p className="text-indigo-700/80 dark:text-indigo-300/80 mb-2.5">
                  Downloads an Excel workbook containing data entry columns + pre-filled Instructions & Reference Sheet tab!
                </p>
                <button
                  onClick={downloadBulkTemplate}
                  className="px-3.5 py-1.5 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl shadow-xs transition-colors flex items-center gap-1.5"
                >
                  <Download className="w-3.5 h-3.5" /> Download Multi-Sheet Excel Template (.XLSX)
                </button>
              </div>

              <div className="border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-3xl p-8 text-center hover:border-emerald-500 transition-colors bg-slate-50/50 dark:bg-slate-800/30">
                <Upload className="w-10 h-10 text-emerald-600 mx-auto mb-2" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white mb-1">
                  Step 2: Upload Completed File
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mb-4">
                  Upload your filled `.csv` file. All rows will be validated cell-by-cell before update!
                </p>
                <label className="cursor-pointer inline-flex items-center px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-2xl text-xs shadow-sm transition-all">
                  <span>Browse & Upload File</span>
                  <input
                    type="file"
                    accept=".csv,.txt,.xlsx"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </label>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* BULK PRE-IMPORT REVIEW & APPROVAL DRAWER/MODAL */}
      {showBulkPreviewModal && (
        <div ref={showBulkPreviewModalDialogRef} className="fixed inset-0 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-5xl w-full shadow-2xl max-h-[90vh] flex flex-col">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4 shrink-0">
              <div>
                <h2 className="text-xl font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <FileText className="w-6 h-6 text-indigo-600" />
                  Bulk Data Verification & Pre-Import Review
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Review and edit validated rows before approving data import into HT Master Data.
                </p>
              </div>
              <button onClick={() => setShowBulkPreviewModal(false)} className="text-slate-500 hover:text-slate-600">
                <X className="w-6 h-6" />
              </button>
            </div>

            {/* Validation Summary Stat Bar */}
            <div className="py-4 flex items-center justify-between gap-3 flex-wrap shrink-0">
              <div className="flex items-center gap-2">
                <span className="px-3 py-1 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 font-bold text-xs rounded-xl border border-slate-200 dark:border-slate-700">
                  Total Parsed: {bulkParsedRows.length} Rows
                </span>
                <span className="px-3 py-1 bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400 font-bold text-xs rounded-xl border border-emerald-200 dark:border-emerald-800">
                  Ready to Import: {bulkParsedRows.filter(r => r.status === 'valid' && r.isSelected).length}
                </span>
                <span className="px-3 py-1 bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-400 font-bold text-xs rounded-xl border border-amber-200 dark:border-amber-800">
                  Duplicates: {bulkParsedRows.filter(r => r.status === 'duplicate').length}
                </span>
                {bulkParsedRows.some(r => r.status === 'error') && (
                  <span className="px-3 py-1 bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-400 font-bold text-xs rounded-xl border border-red-200 dark:border-red-800">
                    Errors: {bulkParsedRows.filter(r => r.status === 'error').length}
                  </span>
                )}
              </div>

              {/* Status Filter */}
              <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl text-xs font-semibold">
                <button
                  onClick={() => setBulkFilterStatus('all')}
                  className={`px-2.5 py-1 rounded-lg ${bulkFilterStatus === 'all' ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white font-bold shadow-xs' : 'text-slate-500'}`}
                >
                  All ({bulkParsedRows.length})
                </button>
                <button
                  onClick={() => setBulkFilterStatus('valid')}
                  className={`px-2.5 py-1 rounded-lg ${bulkFilterStatus === 'valid' ? 'bg-white dark:bg-slate-900 text-emerald-600 font-bold shadow-xs' : 'text-slate-500'}`}
                >
                  Valid ({bulkParsedRows.filter(r => r.status === 'valid').length})
                </button>
                <button
                  onClick={() => setBulkFilterStatus('error')}
                  className={`px-2.5 py-1 rounded-lg ${bulkFilterStatus === 'error' ? 'bg-white dark:bg-slate-900 text-red-600 font-bold shadow-xs' : 'text-slate-500'}`}
                >
                  Errors ({bulkParsedRows.filter(r => r.status === 'error').length})
                </button>
              </div>
            </div>

            {/* Interactive Verification Data Table */}
            <div className="flex-1 overflow-y-auto rounded-2xl border border-slate-200 dark:border-slate-800">
              <table className="w-full text-left text-xs whitespace-nowrap">
                <thead className="sticky top-0 bg-slate-50 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 font-bold text-slate-700 dark:text-slate-300">
                  <tr>
                    <th className="p-3 text-center w-10">
                      <input
                        type="checkbox"
                        checked={bulkParsedRows.every(r => r.isSelected)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setBulkParsedRows(prev => prev.map(r => ({ ...r, isSelected: checked })));
                        }}
                        className="rounded border-slate-300"
                      />
                    </th>
                    <th className="p-3 w-12">Row</th>
                    <th className="p-3">Category</th>
                    <th className="p-3">Target Field Name</th>
                    <th className="p-3">Dropdown Choice Value</th>
                    <th className="p-3">Cell Validation Status</th>
                    <th className="p-3 text-center w-12">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {bulkParsedRows
                    .filter(r => bulkFilterStatus === 'all' || r.status === bulkFilterStatus)
                    .map((row) => (
                      <tr
                        key={row.id}
                        className={`hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                          row.status === 'error' ? 'bg-red-50/40 dark:bg-red-950/20' : row.status === 'duplicate' ? 'bg-amber-50/40 dark:bg-amber-950/20' : ''
                        }`}
                      >
                        <td className="p-3 text-center">
                          <input
                            type="checkbox"
                            disabled={row.status === 'error'}
                            checked={row.isSelected}
                            onChange={(e) => {
                              const checked = e.target.checked;
                              setBulkParsedRows(prev => prev.map(r => r.id === row.id ? { ...r, isSelected: checked } : r));
                            }}
                            className="rounded border-slate-300"
                          />
                        </td>
                        <td className="p-3 font-mono font-semibold text-slate-500">#{row.rowIndex}</td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded-full font-bold bg-pink-50 text-pink-600 dark:bg-pink-950/50 dark:text-pink-400">
                            {row.category}
                          </span>
                        </td>
                        <td className="p-3 font-bold text-slate-800 dark:text-slate-200">
                          {row.fieldLabel}
                        </td>
                        <td className="p-3 font-semibold text-slate-900 dark:text-white">
                          <input
                            type="text"
                            value={row.optionValue}
                            onChange={(e) => {
                              const val = e.target.value;
                              setBulkParsedRows(prev => prev.map(r => {
                                if (r.id === row.id) {
                                  const isErr = !val.trim();
                                  return {
                                    ...r,
                                    optionValue: val,
                                    status: isErr ? 'error' : 'valid',
                                    errorMessage: isErr ? 'Choice value cannot be blank' : undefined,
                                    isSelected: !isErr
                                  };
                                }
                                return r;
                              }));
                            }}
                            className="bg-white dark:bg-slate-800 px-2.5 py-1 border border-slate-200 dark:border-slate-700 rounded-lg font-bold text-xs w-full max-w-xs focus:ring-1 focus:ring-emerald-500"
                          />
                        </td>
                        <td className="p-3">
                          {row.status === 'valid' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-400 border border-emerald-200/60">
                              <CheckCircle2 className="w-3.5 h-3.5" /> Valid & Ready
                            </span>
                          ) : row.status === 'duplicate' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-bold bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-400 border border-amber-200/60" title={row.errorMessage}>
                              <AlertCircle className="w-3.5 h-3.5" /> {row.errorMessage || 'Duplicate Choice'}
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full font-bold bg-red-50 text-red-700 dark:bg-red-950/60 dark:text-red-400 border border-red-200/60">
                              <AlertCircle className="w-3.5 h-3.5" /> {row.errorMessage || 'Invalid Cell'}
                            </span>
                          )}
                        </td>
                        <td className="p-3 text-center">
                          <button
                            onClick={() => setBulkParsedRows(prev => prev.filter(r => r.id !== row.id))}
                            className="p-1.5 text-slate-500 hover:text-red-600 dark:hover:text-red-400 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                            title="Delete row from import preview"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>

            {/* Modal Actions Footer */}
            <div className="mt-4 pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3 shrink-0">
              <button
                onClick={() => setShowBulkPreviewModal(false)}
                className="px-5 py-2.5 font-bold text-xs text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-2xl transition-colors"
              >
                Cancel
              </button>

              <div className="flex items-center gap-2">
                <button
                  onClick={handleApproveBulkImport}
                  disabled={isImportingBulk || bulkParsedRows.filter(r => r.isSelected && r.status !== 'error').length === 0}
                  className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold rounded-2xl text-xs shadow-md transition-all flex items-center gap-2"
                >
                  {isImportingBulk ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin" /> Importing Data...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      Approve & Update Master Data ({bulkParsedRows.filter(r => r.isSelected && r.status !== 'error').length} Rows)
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SECTION HEADER MANAGEMENT MODAL */}
      {showSectionManagerModal && (
        <div ref={showSectionManagerModalDialogRef} className="fixed inset-0 bg-slate-900/70 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-2xl w-full shadow-2xl max-h-[90vh] flex flex-col">
            {/* Modal Header */}
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-4 shrink-0">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-2xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
                  <Layers className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-lg font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                    Manage Section Headers
                  </h2>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                    Category: <strong className="text-emerald-700 dark:text-emerald-300">{getCategoryFriendlyLabel(activeTab)}</strong> ({activeTab})
                  </p>
                </div>
              </div>
              <button
                onClick={() => {
                  setShowSectionManagerModal(false);
                  setEditingSectionHeader(null);
                }}
                className="p-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Quick Add Section Header Form */}
            <form onSubmit={handleCreateSectionHeader} className="py-4 border-b border-slate-100 dark:border-slate-800 flex items-center gap-2">
              <div className="relative flex-1">
                <Layers className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-500" />
                <input
                  type="text"
                  required
                  placeholder="Enter new Section Heading title..."
                  value={newSectionHeaderInput}
                  onChange={(e) => setNewSectionHeaderInput(e.target.value)}
                  className="w-full pl-10 pr-3 py-2 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-500 outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={isSectionOpInProgress || !newSectionHeaderInput.trim()}
                className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white rounded-xl text-xs font-bold shadow-sm transition-all flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                <Plus className="w-3.5 h-3.5" /> Add Section
              </button>
            </form>

            {/* Sections List */}
            <div className="flex-1 overflow-y-auto py-3 space-y-2.5">
              {availableSections.map((secName, idx) => {
                const questionCount = allGroupedFields.filter(g => g.section === secName).length;
                const isEditing = editingSectionHeader?.oldName === secName;

                return (
                  <div
                    key={secName}
                    className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/80 flex items-center justify-between gap-3"
                  >
                    {isEditing ? (
                      <div className="flex items-center gap-2 flex-1">
                        <input
                          type="text"
                          value={editingSectionHeader.newName}
                          onChange={(e) => setEditingSectionHeader({ ...editingSectionHeader, newName: e.target.value })}
                          className="flex-1 px-3 py-1.5 bg-white dark:bg-slate-900 border border-emerald-500 rounded-xl text-xs font-bold text-slate-900 dark:text-white outline-none"
                          autoFocus
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleSaveRenameSectionHeader(editingSectionHeader.oldName, editingSectionHeader.newName);
                            if (e.key === 'Escape') setEditingSectionHeader(null);
                          }}
                        />
                        <button
                          onClick={() => handleSaveRenameSectionHeader(editingSectionHeader.oldName, editingSectionHeader.newName)}
                          disabled={isSectionOpInProgress}
                          className="px-3 py-1.5 bg-emerald-600 text-white rounded-xl text-xs font-bold cursor-pointer"
                        >
                          Save
                        </button>
                        <button
                          onClick={() => setEditingSectionHeader(null)}
                          className="px-3 py-1.5 bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <div className="flex items-center gap-2.5 min-w-0">
                          <span className="w-6 h-6 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 text-xs font-bold flex items-center justify-center shrink-0">
                            {idx + 1}
                          </span>
                          <div className="min-w-0">
                            <h4 className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                              {secName}
                            </h4>
                            <span className="text-[11px] text-slate-500 font-medium">
                              {questionCount} question{questionCount !== 1 ? 's' : ''} mapped
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            onClick={() => setEditingSectionHeader({ oldName: secName, newName: secName })}
                            className="p-1.5 rounded-lg bg-white dark:bg-slate-700 hover:bg-slate-100 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-600 text-xs font-bold cursor-pointer"
                            title="Rename Section Heading"
                          >
                            <Edit2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleDeleteSectionHeader(secName)}
                            className="p-1.5 rounded-lg bg-white dark:bg-slate-700 hover:bg-rose-50 text-rose-600 dark:text-rose-400 border border-slate-200 dark:border-slate-600 text-xs font-bold cursor-pointer"
                            title="Delete Section Heading"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}

              {availableSections.length === 0 && (
                <div className="py-8 text-center text-xs text-slate-500">
                  No section headers found. Create one using the input above!
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-end">
              <button
                onClick={() => {
                  setShowSectionManagerModal(false);
                  setEditingSectionHeader(null);
                }}
                className="px-5 py-2 bg-slate-900 dark:bg-white text-white dark:text-slate-900 rounded-xl text-xs font-bold cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Password Verification Modal for Deletion */}
      {deletePasswordModal.isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 animate-in fade-in">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between pb-3 border-b border-slate-100 dark:border-slate-800">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-2xl bg-rose-100 dark:bg-rose-950/60 text-rose-600 dark:text-rose-400 flex items-center justify-center shrink-0">
                  <Lock className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-extrabold text-slate-900 dark:text-white">
                    Confirm Password to Delete
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Security check required for deletion
                  </p>
                </div>
              </div>
              <button
                onClick={() => setDeletePasswordModal(prev => ({ ...prev, isOpen: false }))}
                className="p-1 text-slate-500 hover:text-slate-600 dark:hover:text-slate-300 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-3.5 bg-rose-50/80 dark:bg-rose-950/40 rounded-2xl border border-rose-200/80 dark:border-rose-900/60 text-xs text-rose-800 dark:text-rose-300 space-y-1">
              <p className="font-extrabold">
                ⚠️ You are deleting {deletePasswordModal.type === 'CATEGORY' ? 'Category' : deletePasswordModal.type === 'FIELD' ? 'Field' : 'Option'}: "{deletePasswordModal.targetName}"
              </p>
              <p className="text-[11px] opacity-90">
                Please enter your account password to confirm and authorize this deletion.
              </p>
            </div>

            <form onSubmit={handleConfirmPasswordDelete} className="space-y-4 pt-1">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5">
                  Your Account Password ({currentUser?.email || 'User'})
                </label>
                <input
                  type="password"
                  required
                  placeholder="Enter your password..."
                  value={deletePasswordModal.passwordInput}
                  onChange={(e) => setDeletePasswordModal(prev => ({ ...prev, passwordInput: e.target.value }))}
                  className="w-full px-4 py-2.5 bg-slate-50 dark:bg-slate-800/80 border border-slate-300 dark:border-slate-700 rounded-xl text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-rose-500/20 focus:border-rose-500 outline-none"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setDeletePasswordModal(prev => ({ ...prev, isOpen: false }))}
                  className="px-4 py-2.5 text-xs font-bold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={deletePasswordModal.isVerifying}
                  className="px-5 py-2.5 bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white font-extrabold text-xs rounded-xl shadow-md transition-all flex items-center gap-2 cursor-pointer"
                >
                  {deletePasswordModal.isVerifying ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Verifying...
                    </>
                  ) : (
                    <>
                      <Trash2 className="w-3.5 h-3.5" /> Confirm & Delete
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
