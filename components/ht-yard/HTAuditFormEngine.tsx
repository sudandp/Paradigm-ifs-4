import { useDialog } from '../../hooks/useDialog';
import React, { useState, useEffect, useRef, useMemo } from 'react';
import { 
  CheckCircle2, HelpCircle, Check, Plus, Minus, Pencil, X, Calendar, 
  Image, Hash, AlignLeft, MapPin, Sparkles, Clock, ExternalLink, 
  Activity, Cpu, Layers, ShieldCheck, Sliders, RefreshCw, AlertTriangle,
  Trash2, Settings2, Tag, Copy
} from 'lucide-react';
import { ModuleSpec, HTAuditResponse, FieldSpec } from '../../types/htYard';
import { htYardMasterDataService } from '../../services/htYardMasterDataService';
import { htYardFieldSpecService, resolveCategoryForModule } from '../../services/htYardFieldSpecService';
import { htEquipmentCatalogService, EquipmentCatalogItem } from '../../services/htEquipmentCatalogService';
import { reverseGeocode } from '../../utils/locationUtils';
import { Geolocation } from '@capacitor/geolocation';
import { HTPhotoCaptureWidget } from './HTPhotoCaptureWidget.tsx';
import toast from 'react-hot-toast';

// Reusable Date Picker with strict DD/MM/YYYY formatting & pop-up calendar trigger
const HTDatePickerInput: React.FC<{
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}> = ({ value, onChange, placeholder = 'DD/MM/YYYY', className = '', disabled = false }) => {
  const hiddenDateRef = useRef<HTMLInputElement>(null);

  // Format value for display: if it comes as YYYY-MM-DD, show as DD/MM/YYYY
  const displayVal = useMemo(() => {
    if (!value) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const [y, m, d] = value.split('-');
      return `${d}/${m}/${y}`;
    }
    return value;
  }, [value]);

  const isoVal = useMemo(() => {
    if (!value) return '';
    if (/^\d{2}\/\d{2}\/\d{4}$/.test(value)) {
      const [d, m, y] = value.split('/');
      return `${y}-${m}-${d}`;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    return '';
  }, [value]);

  const handleTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    let input = e.target.value.replace(/[^\d/]/g, '');
    if (input.length === 2 && !input.includes('/') && e.target.value.length > (displayVal?.length || 0)) {
      input = `${input}/`;
    } else if (input.length === 5 && input.split('/').length === 2 && e.target.value.length > (displayVal?.length || 0)) {
      input = `${input}/`;
    }
    if (input.length > 10) input = input.slice(0, 10);
    onChange(input);
  };

  const handleNativeDateChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawIso = e.target.value; // YYYY-MM-DD
    if (rawIso && /^\d{4}-\d{2}-\d{2}$/.test(rawIso)) {
      const [y, m, d] = rawIso.split('-');
      onChange(`${d}/${m}/${y}`);
    } else {
      onChange(rawIso);
    }
  };

  const openPicker = () => {
    if (hiddenDateRef.current) {
      if (typeof hiddenDateRef.current.showPicker === 'function') {
        try {
          hiddenDateRef.current.showPicker();
        } catch {
          hiddenDateRef.current.focus();
          hiddenDateRef.current.click();
        }
      } else {
        hiddenDateRef.current.focus();
        hiddenDateRef.current.click();
      }
    }
  };

  return (
    <div className="relative flex items-center w-full">
      <input
        type="text"
        disabled={disabled}
        value={displayVal}
        onChange={handleTextChange}
        placeholder={placeholder}
        maxLength={10}
        className={`w-full pl-3.5 pr-10 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all ${className}`}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={openPicker}
        className="absolute right-2 p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-100 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
        title="Open Calendar Picker (DD/MM/YYYY)"
      >
        <Calendar className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
      </button>
      <input
        ref={hiddenDateRef}
        type="date"
        tabIndex={-1}
        value={isoVal}
        onChange={handleNativeDateChange}
        className="sr-only absolute pointer-events-none opacity-0"
      />
    </div>
  );
};

// Reusable Time Picker with HH:MM format & pop-up clock trigger
const HTTimePickerInput: React.FC<{
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}> = ({ value, onChange, placeholder = 'HH:MM (e.g. 14:30)', className = '', disabled = false }) => {
  const hiddenTimeRef = useRef<HTMLInputElement>(null);

  const openPicker = () => {
    if (hiddenTimeRef.current) {
      if (typeof hiddenTimeRef.current.showPicker === 'function') {
        try {
          hiddenTimeRef.current.showPicker();
        } catch {
          hiddenTimeRef.current.focus();
          hiddenTimeRef.current.click();
        }
      } else {
        hiddenTimeRef.current.focus();
        hiddenTimeRef.current.click();
      }
    }
  };

  return (
    <div className="relative flex items-center w-full">
      <input
        type="text"
        disabled={disabled}
        value={value || ''}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`w-full pl-3.5 pr-10 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all ${className}`}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={openPicker}
        className="absolute right-2 p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-100 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
        title="Open Clock / Time Picker"
      >
        <Clock className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
      </button>
      <input
        ref={hiddenTimeRef}
        type="time"
        tabIndex={-1}
        value={value && /^\d{2}:\d{2}/.test(value) ? value.slice(0, 5) : ''}
        onChange={(e) => onChange(e.target.value)}
        className="sr-only absolute pointer-events-none opacity-0"
      />
    </div>
  );
};

// Reusable Date & Time Picker with DD/MM/YYYY HH:MM format
const HTDateTimePickerInput: React.FC<{
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
}> = ({ value, onChange, placeholder = 'DD/MM/YYYY HH:MM', className = '', disabled = false }) => {
  const hiddenDateTimeRef = useRef<HTMLInputElement>(null);

  const displayVal = useMemo(() => {
    if (!value) return '';
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
      const [dPart, tPart] = value.split('T');
      const [y, m, d] = dPart.split('-');
      return `${d}/${m}/${y} ${tPart.slice(0, 5)}`;
    }
    return value;
  }, [value]);

  const isoVal = useMemo(() => {
    if (!value) return '';
    if (/^\d{2}\/\d{2}\/\d{4}\s+\d{2}:\d{2}/.test(value)) {
      const [dPart, tPart] = value.split(/\s+/);
      const [d, m, y] = dPart.split('/');
      return `${y}-${m}-${d}T${tPart}`;
    }
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) {
      return value.slice(0, 16);
    }
    return '';
  }, [value]);

  const openPicker = () => {
    if (hiddenDateTimeRef.current) {
      if (typeof hiddenDateTimeRef.current.showPicker === 'function') {
        try {
          hiddenDateTimeRef.current.showPicker();
        } catch {
          hiddenDateTimeRef.current.focus();
          hiddenDateTimeRef.current.click();
        }
      } else {
        hiddenDateTimeRef.current.focus();
        hiddenDateTimeRef.current.click();
      }
    }
  };

  const handleNativeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value; // YYYY-MM-DDTHH:MM
    if (raw && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(raw)) {
      const [dPart, tPart] = raw.split('T');
      const [y, m, d] = dPart.split('-');
      onChange(`${d}/${m}/${y} ${tPart}`);
    } else {
      onChange(raw);
    }
  };

  return (
    <div className="relative flex items-center w-full">
      <input
        type="text"
        disabled={disabled}
        value={displayVal}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`w-full pl-3.5 pr-10 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all ${className}`}
      />
      <button
        type="button"
        disabled={disabled}
        onClick={openPicker}
        className="absolute right-2 p-1.5 rounded-lg text-slate-500 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-slate-100 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
        title="Open Date & Time Picker (DD/MM/YYYY HH:MM)"
      >
        <Calendar className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
      </button>
      <input
        ref={hiddenDateTimeRef}
        type="datetime-local"
        tabIndex={-1}
        value={isoVal}
        onChange={handleNativeChange}
        className="sr-only absolute pointer-events-none opacity-0"
      />
    </div>
  );
};

export interface CustomStage {
  key: string;
  title: string;
  subtitle?: string;
  content: React.ReactNode;
  isDone?: boolean;
}

interface HTAuditFormEngineProps {
  spec: ModuleSpec;
  equipmentInstanceId?: string;
  selectedManufacturer?: string;
  responses: Record<string, HTAuditResponse>;
  onChangeResponse: (key: string, val: Partial<HTAuditResponse>) => void;
  customStages?: CustomStage[];
  onLogAction?: (entry: { actionType: 'CREATE' | 'EDIT' | 'DELETE' | 'DUPLICATE' | 'SAVE'; target: string; details: string }) => void;
  duplicatedStages?: Record<string, { id: string; label: string }[]>;
  onDuplicatedStagesChange?: (stages: Record<string, { id: string; label: string }[]>) => void;
}

export const HTAuditFormEngine: React.FC<HTAuditFormEngineProps> = ({
  spec,
  equipmentInstanceId = 'site',
  selectedManufacturer,
  responses,
  onChangeResponse,
  customStages = [],
  onLogAction,
  duplicatedStages: propsDuplicatedStages,
  onDuplicatedStagesChange
}) => {
  const [activeSpecState, setActiveSpecState] = useState<ModuleSpec>(spec);
  const [activeSectionKey, setActiveSectionKey] = useState<string>(spec.sections[0]?.sectionKey || '');
  const [masterOptionsMap, setMasterOptionsMap] = useState<Record<string, any[]>>({});
  
  // Smart GPS & Catalog States
  const [fetchingGpsKey, setFetchingGpsKey] = useState<string | null>(null);
  const [showCatalogModal, setShowCatalogModal] = useState<boolean>(false);
  const showCatalogModalDialogRef = useDialog(!!showCatalogModal, () => setShowCatalogModal(false));
  const [catalogSearch, setCatalogSearch] = useState<string>('');
  const [catalogCategoryFilter, setCatalogCategoryFilter] = useState<string>('ALL');

  // Dynamic stage duplication state
  const [duplicatedStages, setDuplicatedStages] = useState<Record<string, { id: string; label: string }[]>>(
    propsDuplicatedStages || {}
  );
  // editingTitleId: the duplicate stage currently being renamed in the RIGHT PANEL header
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [editingTitleValue, setEditingTitleValue] = useState('');
  const titleInputRef = useRef<HTMLInputElement>(null);

  // Field Editing Modal State
  const [editingField, setEditingField] = useState<{
    sectionKey: string;
    sectionTitle: string;
    fieldKey: string;
    fieldLabel: string;
    fieldType: string;
    unit: string;
    placeholder: string;
    optionsCategory?: string;
    optionsFieldKey?: string;
    parentFieldKey?: string;
    isCustom?: boolean;
  } | null>(null);
  const [fieldModalChoices, setFieldModalChoices] = useState<any[]>([]);
  const [quickAddChoiceInput, setQuickAddChoiceInput] = useState('');
  const [isSavingField, setIsSavingField] = useState(false);

  // Add Field to Section Modal State
  const [showAddFieldModal, setShowAddFieldModal] = useState(false);
  const showAddFieldModalDialogRef = useDialog(!!showAddFieldModal, () => setShowAddFieldModal(false));
  const [newFieldLabel, setNewFieldLabel] = useState('');
  const [newFieldType, setNewFieldType] = useState('select');
  const [newFieldUnit, setNewFieldUnit] = useState('');
  const [newFieldPlaceholder, setNewFieldPlaceholder] = useState('');
  const [newFieldChoices, setNewFieldChoices] = useState('');
  const [isAddingField, setIsAddingField] = useState(false);

  // Add Section / Stage Modal State
  const [showAddSectionModal, setShowAddSectionModal] = useState(false);
  const showAddSectionModalDialogRef = useDialog(!!showAddSectionModal, () => setShowAddSectionModal(false));
  const [newSectionTitle, setNewSectionTitle] = useState('');
  const [isAddingSection, setIsAddingSection] = useState(false);

  // Duplicate Question / Unit Modal State (e.g. Fire Extinguishers Unit 2, Unit 3)
  const [duplicatingField, setDuplicatingField] = useState<{
    field: FieldSpec;
    sectionKey: string;
    sectionTitle: string;
    newLabel: string;
  } | null>(null);
  const [isDuplicatingField, setIsDuplicatingField] = useState(false);

  const MODULE_TO_CAT_MAP: Record<string, string> = {
    'RMU': 'RMUMD',
    'Transformer': 'TRMaster Data',
    'LT_Kiosk': 'LTKMD',
    'VCB': 'VCB',
    'Switchgear': 'Switchgear',
    'HT_Panel': 'HT_Panel',
    'Meter_Cubicle': 'Meter_Cubicle',
    'CSS': 'CSS',
    'HT_Yard_Common': 'HTYardCommon'
  };

  const handleConfirmDuplicateQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!duplicatingField || !duplicatingField.newLabel.trim()) return;
    setIsDuplicatingField(true);
    try {
      const cat = (MODULE_TO_CAT_MAP[spec.moduleType] || resolveCategoryForModule(spec.moduleType) || 'RMUMD') as any;
      await htYardFieldSpecService.duplicateField(
        cat,
        spec.moduleType,
        duplicatingField.sectionKey,
        duplicatingField.sectionTitle,
        duplicatingField.field,
        duplicatingField.newLabel.trim()
      );
      toast.success(`Duplicated "${duplicatingField.field.label}" → "${duplicatingField.newLabel.trim()}" with all follow-up questions!`);
      if (onLogAction) {
        onLogAction({
          actionType: 'DUPLICATE',
          target: duplicatingField.field.label,
          details: `Duplicated question "${duplicatingField.field.label}" to "${duplicatingField.newLabel.trim()}"`
        });
      }
      setDuplicatingField(null);
      await loadMergedSpec();
      await loadCategoryOptions();
    } catch (err) {
      toast.error('Failed to duplicate question');
    } finally {
      setIsDuplicatingField(false);
    }
  };

  // Load choices when editing a field
  useEffect(() => {
    if (editingField && (editingField.fieldType === 'select' || editingField.fieldType === 'searchable_select')) {
      const cat = (editingField.optionsCategory || resolveCategoryForModule(spec.moduleType) || 'RMUMD') as any;
      const targetKey = editingField.optionsFieldKey || editingField.fieldKey;
      htYardMasterDataService.getMasterOptions(cat).then(opts => {
        const matching = opts.filter(o => (o.fieldKey === targetKey || o.fieldKey === editingField.fieldKey) && o.isActive !== false);
        setFieldModalChoices(matching);
      }).catch(() => setFieldModalChoices([]));
    } else {
      setFieldModalChoices([]);
    }
  }, [editingField, spec.moduleType]);

  useEffect(() => {
    if (propsDuplicatedStages) {
      setDuplicatedStages(propsDuplicatedStages);
    }
  }, [propsDuplicatedStages]);

  const updateDuplicatedStages = (newStages: Record<string, { id: string; label: string }[]>) => {
    setDuplicatedStages(newStages);
    if (onDuplicatedStagesChange) {
      onDuplicatedStagesChange(newStages);
    }
  };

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

  // Save changes to field configuration
  const handleSaveFieldConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingField || !editingField.fieldLabel.trim()) return;
    const scrollPos = captureScrollPosition();
    const targetKey = editingField.fieldKey;
    const parentKey = editingField.parentFieldKey;
    setIsSavingField(true);
    try {
      const cat = (editingField.optionsCategory || resolveCategoryForModule(spec.moduleType) || MODULE_TO_CAT_MAP[spec.moduleType] || 'LTKMD') as any;
      await htYardFieldSpecService.saveFieldSpec({
        category: cat,
        moduleType: spec.moduleType,
        sectionKey: editingField.sectionKey,
        sectionTitle: editingField.sectionTitle,
        fieldKey: editingField.fieldKey,
        fieldLabel: editingField.fieldLabel.trim(),
        fieldType: editingField.fieldType as any,
        optionsCategory: cat,
        optionsFieldKey: editingField.optionsFieldKey || editingField.fieldKey,
        parentFieldKey: editingField.parentFieldKey,
        unit: editingField.unit.trim() || undefined,
        placeholder: editingField.placeholder.trim() || undefined,
        isCustom: editingField.isCustom ?? true
      });

      // Also update fieldLabel in existing responses state so that it reflects immediately
      const activeStage = allStages.find(s => s.key === activeSectionKey);
      const instancePrefix = activeStage?.isDuplicate ? `${equipmentInstanceId}_${activeStage.key}` : `${equipmentInstanceId}_${activeSection?.sectionKey}`;
      const itemKey = `${instancePrefix}_${editingField.fieldKey}`;
      if (responses[itemKey]) {
        onChangeResponse(itemKey, {
          ...responses[itemKey],
          fieldLabel: editingField.fieldLabel.trim()
        });
      }

      toast.success(`Updated question "${editingField.fieldLabel}"!`);
      setEditingField(null);
      await loadMergedSpec();
      await loadCategoryOptions();

      const targetId = parentKey ? `ht-audit-sub-field-${targetKey}` : `ht-audit-field-${targetKey}`;
      restoreScrollPosition(scrollPos, targetId);
    } catch (err) {
      toast.error('Failed to update question');
    } finally {
      setIsSavingField(false);
    }
  };

  // Add new field to the active section
  const handleAddNewFieldToSection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFieldLabel.trim()) return;
    setIsAddingField(true);
    try {
      const cat = (MODULE_TO_CAT_MAP[spec.moduleType] || 'LTKMD') as any;
      const cleanKey = `custom_${newFieldLabel.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now().toString().slice(-4)}`;
      const activeStage = allStages.find(s => s.key === activeSectionKey);
      const sectionKey = (activeStage?.type === 'spec' || activeStage?.type === 'spec_dup') && activeStage.section ? activeStage.section.sectionKey : activeSectionKey;
      const sectionTitle = activeStage?.title || 'Equipment Details';

      await htYardFieldSpecService.saveFieldSpec({
        category: cat,
        moduleType: spec.moduleType,
        sectionKey: sectionKey,
        sectionTitle: sectionTitle,
        fieldKey: cleanKey,
        fieldLabel: newFieldLabel.trim(),
        fieldType: newFieldType as any,
        optionsCategory: cat,
        optionsFieldKey: cleanKey,
        unit: newFieldUnit.trim() || undefined,
        placeholder: newFieldPlaceholder.trim() || undefined,
        isCustom: true
      });

      // If initial choices provided
      if (newFieldChoices.trim() && (newFieldType === 'select' || newFieldType === 'searchable_select')) {
        const choiceItems = newFieldChoices.split(/[,\n]/).map(c => c.trim()).filter(Boolean);
        for (const choice of choiceItems) {
          await htYardMasterDataService.saveMasterOption({
            category: cat,
            fieldKey: cleanKey,
            optionValue: choice,
            isActive: true
          });
        }
      }

      toast.success(`Added question "${newFieldLabel.trim()}" to ${sectionTitle}!`);
      setShowAddFieldModal(false);
      setNewFieldLabel('');
      setNewFieldUnit('');
      setNewFieldPlaceholder('');
      setNewFieldChoices('');
      setNewFieldType('select');
      await loadMergedSpec();
      await loadCategoryOptions();
    } catch (err) {
      toast.error('Failed to add question');
    } finally {
      setIsAddingField(false);
    }
  };

  // Add Sub-Question to Field Modal State
  const [showAddSubQuestionModal, setShowAddSubQuestionModal] = useState(false);
  const [targetParentField, setTargetParentField] = useState<{ key: string; label: string; sectionKey: string; sectionTitle: string } | null>(null);
  const [subQuestionLabel, setSubQuestionLabel] = useState('');
  const [subQuestionType, setSubQuestionType] = useState('select');
  const [subQuestionUnit, setSubQuestionUnit] = useState('');
  const [subQuestionPlaceholder, setSubQuestionPlaceholder] = useState('');
  const [subQuestionChoices, setSubQuestionChoices] = useState('');
  const [isAddingSubQuestion, setIsAddingSubQuestion] = useState(false);

  // Delete/remove field from active section
  const handleDeleteFieldFromSection = async (fieldKey: string, fieldLabel: string) => {
    if (!window.confirm(`Are you sure you want to remove question "${fieldLabel}" from this section?`)) return;
    try {
      const cat = (MODULE_TO_CAT_MAP[spec.moduleType] || 'LTKMD') as any;
      const activeStage = allStages.find(s => s.key === activeSectionKey);
      const sectionKey = (activeStage?.type === 'spec' || activeStage?.type === 'spec_dup') && activeStage.section ? activeStage.section.sectionKey : activeSectionKey;
      await htYardFieldSpecService.deleteFieldSpec(cat, fieldKey, sectionKey);
      toast.success(`Removed question "${fieldLabel}"!`);
      await loadMergedSpec();
      await loadCategoryOptions();
    } catch (err) {
      toast.error('Failed to remove question');
    }
  };

  // Add new sub-question directly inside target parent field
  const handleAddNewSubQuestionToField = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetParentField || !subQuestionLabel.trim()) return;
    const scrollPos = captureScrollPosition();
    setIsAddingSubQuestion(true);
    try {
      const cat = (MODULE_TO_CAT_MAP[spec.moduleType] || 'LTKMD') as any;
      const cleanKey = `sub_${subQuestionLabel.toLowerCase().replace(/[^a-z0-9]/g, '_')}_${Date.now().toString().slice(-4)}`;

      // 1. Save field spec with parentFieldKey
      await htYardFieldSpecService.saveFieldSpec({
        category: cat,
        moduleType: spec.moduleType,
        sectionKey: targetParentField.sectionKey,
        sectionTitle: targetParentField.sectionTitle,
        fieldKey: cleanKey,
        fieldLabel: subQuestionLabel.trim(),
        fieldType: subQuestionType as any,
        optionsCategory: cat,
        optionsFieldKey: cleanKey,
        unit: subQuestionUnit.trim() || undefined,
        placeholder: subQuestionPlaceholder.trim() || undefined,
        parentFieldKey: targetParentField.key,
        isCustom: true
      });

      // 2. Also register in ht_custom_field_targets
      try {
        const raw = localStorage.getItem('ht_custom_field_targets') || '{}';
        const parsed = JSON.parse(raw);
        const list = parsed[cat] || [];
        if (!list.some((t: any) => t.key === cleanKey)) {
          list.push({
            key: cleanKey,
            label: subQuestionLabel.trim(),
            section: targetParentField.sectionTitle,
            parentFieldKey: targetParentField.key
          });
          parsed[cat] = list;
          localStorage.setItem('ht_custom_field_targets', JSON.stringify(parsed));
        }
      } catch (err) {
        console.debug('Failed to update ht_custom_field_targets', err);
      }

      // 3. Save initial choices if select type
      if (subQuestionChoices.trim() && (subQuestionType === 'select' || subQuestionType === 'searchable_select')) {
        const choiceItems = subQuestionChoices.split(/[,\n]/).map(c => c.trim()).filter(Boolean);
        for (const choice of choiceItems) {
          await htYardMasterDataService.saveMasterOption({
            category: cat,
            fieldKey: cleanKey,
            parentFieldKey: targetParentField.key,
            optionValue: choice,
            isActive: true
          });
        }
      }

      toast.success(`Added question "${subQuestionLabel.trim()}" inside "${targetParentField.label}"!`);
      setShowAddSubQuestionModal(false);
      setTargetParentField(null);
      setSubQuestionLabel('');
      setSubQuestionUnit('');
      setSubQuestionPlaceholder('');
      setSubQuestionChoices('');
      setSubQuestionType('select');

      await loadMergedSpec();
      await loadCategoryOptions();

      restoreScrollPosition(scrollPos, `ht-audit-sub-field-${cleanKey}`);
    } catch (err) {
      toast.error('Failed to add sub-question');
    } finally {
      setIsAddingSubQuestion(false);
    }
  };

  // Delete sub-question from parent field
  const handleDeleteSubQuestion = async (subKey: string, subLabel: string) => {
    if (!window.confirm(`Are you sure you want to remove follow-up question "${subLabel}"?`)) return;
    try {
      const cat = (MODULE_TO_CAT_MAP[spec.moduleType] || 'LTKMD') as any;
      const activeStage = allStages.find(s => s.key === activeSectionKey);
      const sectionKey = (activeStage?.type === 'spec' || activeStage?.type === 'spec_dup') && activeStage.section ? activeStage.section.sectionKey : activeSectionKey;
      await htYardFieldSpecService.deleteFieldSpec(cat, subKey, sectionKey);

      // Also clean from ht_custom_field_targets
      try {
        const raw = localStorage.getItem('ht_custom_field_targets');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed[cat]) {
            parsed[cat] = parsed[cat].filter((t: any) => t.key !== subKey);
            localStorage.setItem('ht_custom_field_targets', JSON.stringify(parsed));
          }
        }
      } catch (e) {
        console.debug('Failed to remove from targets', e);
      }

      toast.success(`Removed follow-up question "${subLabel}"!`);
      await loadMergedSpec();
      await loadCategoryOptions();
    } catch (err) {
      toast.error('Failed to remove sub-question');
    }
  };

  // Add choice option to dropdown when editing field
  const handleAddChoiceToField = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingField || !quickAddChoiceInput.trim()) return;
    try {
      const cat = (editingField.optionsCategory || MODULE_TO_CAT_MAP[spec.moduleType] || 'LTKMD') as any;
      const targetKey = editingField.optionsFieldKey || editingField.fieldKey;
      const created = await htYardMasterDataService.saveMasterOption({
        category: cat,
        fieldKey: targetKey,
        optionValue: quickAddChoiceInput.trim(),
        isActive: true
      });
      setFieldModalChoices(prev => [...prev, created]);
      setQuickAddChoiceInput('');
      toast.success(`Added option "${quickAddChoiceInput.trim()}"`);
      await loadCategoryOptions();
    } catch (err) {
      toast.error('Failed to add choice option');
    }
  };

  // Delete choice option from dropdown
  const handleDeleteChoiceOption = async (optId: string, optValue: string) => {
    try {
      const cat = (editingField?.optionsCategory || resolveCategoryForModule(spec.moduleType) || 'RMUMD') as any;
      const targetKey = editingField?.optionsFieldKey || editingField?.fieldKey;
      await htYardMasterDataService.deleteMasterOption(optId, cat, optValue, targetKey);
      setFieldModalChoices(prev => prev.filter(o => o.id !== optId && o.optionValue !== optValue));
      toast.success(`Removed option "${optValue}"`);
      await loadCategoryOptions();
    } catch (err) {
      toast.error('Failed to remove option');
    }
  };

  // Load dynamically merged specs (baseline + custom field overrides)
  const loadMergedSpec = async () => {
    try {
      const merged = await htYardFieldSpecService.getMergedModuleSpec(spec.moduleType);
      setActiveSpecState({
        ...merged,
        sections: merged.sections.map(s => ({
          ...s,
          fields: s.fields.map(f => ({
            ...f,
            subFields: f.subFields ? f.subFields.map(sf => ({ ...sf })) : []
          }))
        }))
      });
      if (merged.sections.length > 0 && !activeSectionKey) {
        setActiveSectionKey(merged.sections[0].sectionKey);
      }
    } catch (e) {
      setActiveSpecState({ ...spec });
    }
  };

  // When spec changes, master data options update, or custom field definitions update, reload
  useEffect(() => {
    loadMergedSpec();
    loadCategoryOptions();

    const handleSpecUpdate = () => {
      loadMergedSpec();
      loadCategoryOptions();
    };
    window.addEventListener('ht_field_specs_updated', handleSpecUpdate);
    window.addEventListener('ht_master_options_updated', handleSpecUpdate);
    window.addEventListener('ht_categories_updated', handleSpecUpdate);
    return () => {
      window.removeEventListener('ht_field_specs_updated', handleSpecUpdate);
      window.removeEventListener('ht_master_options_updated', handleSpecUpdate);
      window.removeEventListener('ht_categories_updated', handleSpecUpdate);
    };
  }, [spec.moduleType, selectedManufacturer]);

  useEffect(() => {
    if (activeSpecState.sections.length > 0) {
      if (!activeSpecState.sections.some(s => s.sectionKey === activeSectionKey)) {
        setActiveSectionKey(activeSpecState.sections[0].sectionKey);
      }
    } else if (customStages.length > 0) {
      setActiveSectionKey(customStages[0].key);
    }
    // Clear duplicates when switching equipment instance
    setDuplicatedStages({});
    setEditingTitleId(null);
  }, [activeSpecState.moduleType]);

  useEffect(() => {
    loadCategoryOptions();
  }, [activeSpecState, selectedManufacturer]);

  const handleDuplicateStage = (originalKey: string, originalTitle: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const existing = duplicatedStages[originalKey] || [];
    const newId = `dup_${originalKey}_${Date.now()}`;
    const newLabel = `${originalTitle} (Copy ${existing.length + 1})`;
    const updated = { ...duplicatedStages, [originalKey]: [...existing, { id: newId, label: newLabel }] };
    updateDuplicatedStages(updated);
    // Navigate to the duplicate and immediately open the inline title editor
    setActiveSectionKey(newId);
    setEditingTitleId(newId);
    setEditingTitleValue(newLabel);
    if (onLogAction) {
      onLogAction({
        actionType: 'DUPLICATE',
        target: originalTitle,
        details: `Duplicated stage "${originalTitle}" to "${newLabel}"`
      });
    }
    // Focus the input on next frame
    setTimeout(() => titleInputRef.current?.focus(), 50);
  };

  const handleRemoveDuplicate = (originalKey: string, dupId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const existing = duplicatedStages[originalKey] || [];
    const targetStage = existing.find(d => d.id === dupId);
    const updated = { ...duplicatedStages, [originalKey]: existing.filter(d => d.id !== dupId) };
    updateDuplicatedStages(updated);
    if (onLogAction) {
      onLogAction({
        actionType: 'DELETE',
        target: targetStage?.label || 'Duplicate Stage',
        details: `Deleted duplicate stage "${targetStage?.label || dupId}"`
      });
    }
    if (activeSectionKey === dupId) setActiveSectionKey(originalKey);
    if (editingTitleId === dupId) setEditingTitleId(null);
  };

  // Commit live-typed value back
  const handleTitleChange = (newVal: string, originalKey: string, dupId: string) => {
    setEditingTitleValue(newVal);
    if (dupId.startsWith('dup_')) {
      const updated = {
        ...duplicatedStages,
        [originalKey]: (duplicatedStages[originalKey] || []).map(d => d.id === dupId ? { ...d, label: newVal } : d)
      };
      updateDuplicatedStages(updated);
    }
  };

  const handleTitleBlur = async () => {
    if (!editingTitleId) return;
    const finalLabel = editingTitleValue.trim();
    if (!finalLabel) {
      setEditingTitleId(null);
      return;
    }

    if (editingTitleId.startsWith('dup_')) {
      // 1. Duplicate stage rename
      setDuplicatedStages(prev => {
        const updated = { ...prev };
        Object.keys(updated).forEach(origKey => {
          updated[origKey] = updated[origKey].map(d => {
            if (d.id === editingTitleId) {
              if (onLogAction && finalLabel !== d.label) {
                onLogAction({
                  actionType: 'EDIT',
                  target: finalLabel,
                  details: `Renamed duplicate stage to "${finalLabel}"`
                });
              }
              return { ...d, label: finalLabel };
            }
            return d;
          });
        });
        return updated;
      });
      toast.success(`Renamed heading to "${finalLabel}"`);
    } else {
      // 2. Original / custom section rename
      const cat = (MODULE_TO_CAT_MAP[spec.moduleType] || resolveCategoryForModule(spec.moduleType) || 'RMUMD') as any;
      const targetStage = allStages.find(s => s.key === editingTitleId);
      const oldTitle = targetStage?.title || editingTitleId;
      const secKey = targetStage?.originalKey || targetStage?.key || editingTitleId;
      try {
        await htYardFieldSpecService.renameSection(cat, oldTitle, finalLabel, secKey);
        toast.success(`Renamed section heading to "${finalLabel}"`);
        if (onLogAction) {
          onLogAction({
            actionType: 'EDIT',
            target: finalLabel,
            details: `Renamed section "${oldTitle}" to "${finalLabel}"`
          });
        }
        await loadMergedSpec();
      } catch (err) {
        toast.error('Failed to rename section');
      }
    }
    setEditingTitleId(null);
  };

  // Delete/remove any stage or section
  const handleDeleteSection = async (stageKey: string, stageTitle: string, isDuplicate: boolean, originalKey?: string) => {
    if (isDuplicate) {
      handleRemoveDuplicate(originalKey!, stageKey, { stopPropagation: () => {} } as any);
      return;
    }

    if (!window.confirm(`Are you sure you want to remove section "${stageTitle}" and its questions? This action can be undone by resetting defaults in Master Data.`)) {
      return;
    }

    try {
      const cat = (MODULE_TO_CAT_MAP[spec.moduleType] || resolveCategoryForModule(spec.moduleType) || 'RMUMD') as any;
      await htYardFieldSpecService.deleteSection(cat, stageKey);
      await htYardFieldSpecService.deleteSection(cat, stageTitle);
      toast.success(`Removed section "${stageTitle}"`);
      if (onLogAction) {
        onLogAction({
          actionType: 'DELETE',
          target: stageTitle,
          details: `Deleted section "${stageTitle}"`
        });
      }
      await loadMergedSpec();
      if (activeSectionKey === stageKey) {
        const remaining = allStages.filter(s => s.key !== stageKey);
        if (remaining.length > 0) {
          setActiveSectionKey(remaining[0].key);
        }
      }
    } catch (err) {
      toast.error('Failed to remove section');
    }
  };

  // Add brand new section to module
  const handleAddNewSection = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSectionTitle.trim()) return;
    setIsAddingSection(true);
    try {
      const cat = (MODULE_TO_CAT_MAP[spec.moduleType] || resolveCategoryForModule(spec.moduleType) || 'RMUMD') as any;
      const created = await htYardFieldSpecService.saveSection(cat, newSectionTitle.trim());
      toast.success(`Created section "${newSectionTitle.trim()}"!`);
      setShowAddSectionModal(false);
      setNewSectionTitle('');
      await loadMergedSpec();
      setActiveSectionKey(created.sectionKey);
    } catch (err) {
      toast.error('Failed to create section');
    } finally {
      setIsAddingSection(false);
    }
  };

  const loadCategoryOptions = async () => {
    const categoriesNeeded = new Set<string>();
    // Standard HT categories
    ['RMUMD', 'TRMaster Data', 'LTKMD', 'Cable Details', 'HTYardCommon', 'VCB', 'Switchgear', 'HT_Panel', 'Meter_Cubicle', 'CSS'].forEach(c => categoriesNeeded.add(c));
    
    const moduleCat = resolveCategoryForModule(spec.moduleType);
    if (moduleCat) categoriesNeeded.add(moduleCat);
    if (spec.moduleType) categoriesNeeded.add(spec.moduleType);

    // Custom categories from localStorage
    try {
      const storedCats = localStorage.getItem('ht_custom_categories');
      if (storedCats) {
        const parsed = JSON.parse(storedCats);
        if (Array.isArray(parsed)) parsed.forEach(c => categoriesNeeded.add(c));
      }
    } catch {
      /* ignore custom categories storage error */
    }

    // Categories referenced in active fields
    activeSpecState.sections.forEach((sec) => {
      sec.fields.forEach((f) => {
        if (f.optionsCategory) categoriesNeeded.add(f.optionsCategory);
      });
    });

    const map: Record<string, any[]> = {};
    for (const cat of Array.from(categoriesNeeded)) {
      try {
        const options = await htYardMasterDataService.getMasterOptions(
          cat as any,
          selectedManufacturer
        );
        map[cat] = options;
      } catch (e) {
        console.warn('Failed to load master options for', cat);
      }
    }
    setMasterOptionsMap(map);
  };

  // ─── 1. GPS Location Fetching Handler ─────────────────────────────────────────
  const handleFetchGpsLocation = async (itemKey: string, fieldLabel: string, currentResponse: Partial<HTAuditResponse>) => {
    setFetchingGpsKey(itemKey);
    try {
      let lat: number | null = null;
      let lon: number | null = null;
      let accuracy: number = 5;

      try {
        const pos = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 10000 });
        lat = pos.coords.latitude;
        lon = pos.coords.longitude;
        accuracy = Math.round(pos.coords.accuracy || 5);
      } catch (geoErr) {
        if (typeof navigator !== 'undefined' && navigator.geolocation) {
          await new Promise<void>((resolve, reject) => {
            navigator.geolocation.getCurrentPosition(
              (p) => {
                lat = p.coords.latitude;
                lon = p.coords.longitude;
                accuracy = Math.round(p.coords.accuracy || 5);
                resolve();
              },
              (err) => reject(err),
              { enableHighAccuracy: true, timeout: 10000 }
            );
          });
        }
      }

      if (lat == null || lon == null) {
        throw new Error('Could not access device GPS sensor. Please verify location permissions.');
      }

      const address = await reverseGeocode(lat, lon);
      const timestamp = new Date().toLocaleString();
      const geoSummary = `${lat.toFixed(5)}, ${lon.toFixed(5)} | ±${accuracy}m | ${address}`;

      onChangeResponse(itemKey, {
        ...currentResponse,
        responseValue: geoSummary,
        remarks: currentResponse.remarks ? currentResponse.remarks : `Geo-tagged at ${timestamp} (GPS Accuracy ±${accuracy}m)`
      });

      toast.success(`📍 Geo-Tagged: ${address.split(',')[0]} (±${accuracy}m precision)`, { icon: '🎯' });
      if (onLogAction) {
        onLogAction({
          actionType: 'EDIT',
          target: fieldLabel,
          details: `Captured high-precision GPS geo-tag: ${geoSummary}`
        });
      }
    } catch (err: any) {
      console.warn('GPS location fetch error:', err);
      toast.error('GPS Fetch Failed: ' + (err?.message || 'Permission denied'));
    } finally {
      setFetchingGpsKey(null);
    }
  };

  // ─── 2. 1-Click OEM Model & Yard Preset Auto-Fill Handler ─────────────────
  const handleAutoFillFromModel = (catalogItem: EquipmentCatalogItem) => {
    let filledCount = 0;

    // Loop through ALL sections of the active module specification
    activeSpecState.sections.forEach(targetSection => {
      targetSection.fields.forEach(f => {
        const k = f.key.toLowerCase();
        const instancePrefix = `${equipmentInstanceId}_${targetSection.sectionKey}`;
        const targetItemKey = `${instancePrefix}_${f.key}`;
        const existing: HTAuditResponse = responses[targetItemKey] || {
          auditId: equipmentInstanceId || 'audit',
          equipmentInstanceId: equipmentInstanceId !== 'site' ? equipmentInstanceId : undefined,
          moduleType: spec.moduleType,
          sectionKey: targetSection.sectionKey,
          itemNumber: 1,
          fieldKey: f.key,
          fieldLabel: f.label,
          responseValue: '',
          remarks: '',
          photoUrls: [],
          isNotApplicable: false
        };

        let nextVal: string | null = null;

        // 1. Direct customSpecs check from preset
        if (catalogItem.customSpecs && catalogItem.customSpecs[f.key]) {
          nextVal = catalogItem.customSpecs[f.key];
        } 
        // 2. Yard common fields heuristic matching
        else if (catalogItem.category === 'YARD_COMMON') {
          if (k.includes('fenc') || k.includes('height')) nextVal = '2.4 Meters GI Chainlink with 3-strand Razor Barbed Wire';
          else if (k.includes('jelly') || k.includes('gravel')) nextVal = 'Yes';
          else if (k.includes('caution') || k.includes('board') || k.includes('danger')) nextVal = 'Yes';
          else if (k.includes('oil_filt') || k.includes('filtration')) nextVal = 'Completed - Moisture < 15 ppm, Acidity 0.03 mg KOH/g';
          else if (k.includes('bdv') || k.includes('dielectric')) nextVal = 'BDV 62 kV @ 2.5mm gap (Passed > 50 kV standard)';
          else if (k.includes('clean') || k.includes('cleanliness')) nextVal = 'Satisfactory / Clean';
          else if (k.includes('fire') || k.includes('extinguish')) nextVal = 'CO2 4.5kg + DCP 9kg';
          else if (k.includes('sand') || k.includes('bucket')) nextVal = 'Yes';
          else if (k.includes('report') || k.includes('approval') || k.includes('drawing') || k.includes('status')) nextVal = 'Yes';
        }
        // 3. Equipment technical specs matching
        else {
          if (k.includes('mfr') || k.includes('manufacturer') || f.isManufacturerField) {
            nextVal = catalogItem.manufacturer;
          } else if (k.includes('model')) {
            nextVal = catalogItem.modelNumber;
          } else if (k.includes('capacity') || k.includes('rating') || k.includes('current')) {
            nextVal = catalogItem.ratingCapacity || catalogItem.ratedCurrent || '';
          } else if (k.includes('voltage') || k.includes('rated_kv')) {
            nextVal = catalogItem.ratedVoltage;
          } else if (k.includes('breaking') || k.includes('ka')) {
            nextVal = catalogItem.breakingCapacity || '21 kA / 3s';
          } else if (k.includes('insul') || k.includes('medium') || k.includes('oil') || k.includes('gas') || k.includes('sf6')) {
            nextVal = catalogItem.insulationMedium || (catalogItem.category === 'RMU' ? 'SF6 Gas (1.42 bar)' : 'Mineral Oil Class 1');
          } else if (k.includes('life') || k.includes('span')) {
            nextVal = `${catalogItem.standardLifeSpanYears} Years`;
          } else if (k.includes('cool') || k.includes('phase')) {
            nextVal = catalogItem.coolingType || catalogItem.phases || '';
          } else if (k.includes('cable_rating')) {
            nextVal = catalogItem.category === 'RMU' ? '3C x 300 sq.mm XLPE' : '3.5C x 240 sq.mm Al XLPE';
          } else if (k.includes('relay') || k.includes('protection')) {
            nextVal = catalogItem.manufacturer.includes('ABB') ? 'ABB REF615 Numerical Relay' :
                      catalogItem.manufacturer.includes('Schneider') ? 'Schneider Micom P122' : 'Numerical Overcurrent + Earth Fault Relay';
          } else if (k.includes('foundation')) {
            nextVal = 'RCC Plinth Foundation (Good Condition)';
          } else if (k.includes('rubber_mat') || k.includes('rain_shade')) {
            nextVal = 'Yes';
          }
        }

        if (nextVal !== null) {
          onChangeResponse(targetItemKey, { ...existing, responseValue: nextVal });
          filledCount++;
        }
      });
    });

    setShowCatalogModal(false);
    toast.success(`✨ 1-Click Auto-Filled ${filledCount} field specifications from ${catalogItem.modelNumber}!`, { icon: '⚡' });
    if (onLogAction) {
      onLogAction({
        actionType: 'EDIT',
        target: catalogItem.modelName,
        details: `1-Click Auto-filled ${filledCount} technical parameters from ${catalogItem.modelNumber}`
      });
    }
  };

  // ─── 3. Life Span & Age Helper ──────────────────────────────────────────────
  const getAssetAgeAndLifespan = (standardLifespanYears: number = 25) => {
    // Look for mfg_year in instance responses
    let mfgYear = new Date().getFullYear();
    const allResp = Object.values(responses);
    const mfgResp = allResp.find(r => 
      (r.fieldKey?.includes('mfg') || r.fieldKey?.includes('year') || r.fieldLabel?.toLowerCase().includes('year')) &&
      r.responseValue && r.responseValue.trim() !== ''
    );
    if (mfgResp?.responseValue) {
      const match = mfgResp.responseValue.match(/\b(19\d\d|20\d\d)\b/);
      if (match) mfgYear = parseInt(match[1], 10);
    }

    const currentYear = new Date().getFullYear();
    const age = Math.max(0, currentYear - mfgYear);
    const rul = Math.max(0, standardLifespanYears - age);
    const percentElapsed = Math.min(100, Math.round((age / standardLifespanYears) * 100));
    const percentRemaining = 100 - percentElapsed;

    let healthStatus: 'GOOD' | 'WARNING' | 'CRITICAL' = 'GOOD';
    let advisory = `Asset is operating within expected nominal lifespan. Continue standard preventive maintenance.`;

    if (rul <= 5 || percentRemaining <= 20) {
      healthStatus = 'CRITICAL';
      advisory = `🚨 Critical Aging Alert: Asset has reached ${percentElapsed}% of design lifespan. Recommend Residual Life Assessment (RLA) & capital replacement planning.`;
    } else if (rul <= 10 || percentRemaining <= 40) {
      healthStatus = 'WARNING';
      advisory = `⚠️ Moderate Aging: Asset is ${age} years old. Recommend enhanced diagnostic testing (DGA, thermography, contact resistance).`;
    }

    return { mfgYear, age, standardLifespanYears, rul, percentElapsed, percentRemaining, healthStatus, advisory };
  };

  const getSectionProgress = (sectionKey: string) => {
    const section = activeSpecState.sections.find(s => s.sectionKey === sectionKey);
    if (!section) return { completed: 0, total: 0, isDone: false };

    const total = section.fields.length;
    let completed = 0;
    section.fields.forEach(field => {
      const itemKey = `${equipmentInstanceId}_${section.sectionKey}_${field.key}`;
      const resp = responses[itemKey];
      if (resp && (resp.isNotApplicable || (resp.responseValue && resp.responseValue.trim() !== ''))) {
        completed++;
      }
    });
    return { completed, total, isDone: total > 0 && completed === total };
  };

  // Build allStages — spec stages with their duplicates interleaved, then custom stages
  const allStages: Array<{
    key: string;
    title: string;
    type: 'spec' | 'spec_dup' | 'custom' | 'custom_dup';
    section?: typeof activeSpecState.sections[0];
    content?: React.ReactNode;
    subtitle: string;
    isDone: boolean;
    originalKey?: string;
    isDuplicate?: boolean;
  }> = [];

  activeSpecState.sections.forEach(s => {
    // Push the original spec stage
    allStages.push({
      key: s.sectionKey,
      title: s.title,
      type: 'spec',
      section: s,
      subtitle: `${s.fields.length} checklist points`,
      isDone: getSectionProgress(s.sectionKey).isDone
    });
    // Push any duplicates of this stage right after it
    (duplicatedStages[s.sectionKey] || []).forEach(dup => {
      allStages.push({
        key: dup.id,
        title: dup.label,
        type: 'spec_dup',
        section: s,  // reuse same fields spec
        subtitle: `${s.fields.length} checklist points (copy)`,
        isDone: false,
        originalKey: s.sectionKey,
        isDuplicate: true
      });
    });
  });

  customStages.forEach(cs => {
    allStages.push({
      key: cs.key,
      title: cs.title,
      type: 'custom',
      content: cs.content,
      subtitle: cs.subtitle || 'Custom stage',
      isDone: cs.isDone || false
    });
    // Push any duplicates of this custom stage right after it
    (duplicatedStages[cs.key] || []).forEach(dup => {
      allStages.push({
        key: dup.id,
        title: dup.label,
        type: 'custom_dup',
        content: cs.content,  // same content node
        subtitle: `${cs.subtitle || 'Custom stage'} (copy)`,
        isDone: false,
        originalKey: cs.key,
        isDuplicate: true
      });
    });
  });

  const activeStageIndex = allStages.findIndex(s => s.key === activeSectionKey);
  const activeStage = allStages[activeStageIndex];
  // spec_dup reuses the same section definition as its original
  const activeSection = (activeStage?.type === 'spec' || activeStage?.type === 'spec_dup')
    ? activeStage.section ?? null
    : null;

  const handleNextSection = () => {
    if (activeStageIndex < allStages.length - 1) {
      setActiveSectionKey(allStages[activeStageIndex + 1].key);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };

  return (
    <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200/80 dark:border-slate-800 shadow-sm overflow-hidden flex flex-col md:flex-row min-h-[600px]">
      
      {/* Left Sidebar Stepper */}
      <div className="w-full md:w-72 md:border-r border-b md:border-b-0 border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/50 p-6 md:p-8 shrink-0">
        <h3 className="text-lg font-bold text-emerald-800 dark:text-emerald-400 mb-8">{spec.title}</h3>
        
        <div className="relative">
          {/* Vertical connecting line */}
          <div className="absolute left-[15px] top-4 bottom-8 w-0.5 bg-slate-200 dark:bg-slate-700 hidden md:block"></div>
          
          <div className="space-y-5">
            {allStages.map((stage, idx) => {
              const isActive = stage.key === activeSectionKey;
              const isDone = stage.isDone;

              return (
                <div key={stage.key} className="relative z-10 group">
                  <div className="flex items-start gap-3">
                    {/* Stage clickable row */}
                    <button
                      onClick={() => setActiveSectionKey(stage.key)}
                      className="flex items-start gap-3 flex-1 text-left min-w-0"
                    >
                      <div className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 border-2 transition-colors mt-0.5 ${
                        isActive
                          ? 'bg-emerald-600 border-emerald-600 text-white'
                          : isDone
                            ? 'bg-emerald-50 border-emerald-500 text-emerald-600 dark:bg-emerald-900/40 dark:border-emerald-500'
                            : stage.isDuplicate
                              ? 'bg-slate-100 border-dashed border-slate-400 text-slate-500 dark:bg-slate-800 dark:border-slate-600'
                              : 'bg-white border-slate-300 text-slate-500 dark:bg-slate-800 dark:border-slate-600'
                      }`}>
                        {isDone && !isActive ? <Check className="w-3.5 h-3.5" /> : <span className="text-xs font-bold">{idx + 1}</span>}
                      </div>

                      <div className="flex flex-col pt-0.5 min-w-0">
                        <span className={`text-sm font-bold transition-colors truncate ${
                          isActive ? 'text-slate-900 dark:text-white' : 'text-slate-500 hover:text-slate-700 dark:hover:text-slate-300'
                        }`}>
                          {stage.title}
                          {stage.isDuplicate && (
                            <span className="ml-1.5 text-[11px] font-bold uppercase tracking-wider text-emerald-500 dark:text-emerald-400">copy</span>
                          )}
                        </span>
                        <span className="text-[11px] text-slate-500 font-medium">
                          {stage.subtitle}
                        </span>
                      </div>
                    </button>

                    {/* Right-side action icons */}
                    <div className="flex items-center gap-1 shrink-0 pt-0.5">
                      {/* + Duplicate: on ALL stages */}
                      <button
                        onClick={e => handleDuplicateStage(stage.originalKey || stage.key, stage.title, e)}
                        className="w-5 h-5 rounded-full bg-emerald-100 hover:bg-emerald-200 dark:bg-emerald-900/40 dark:hover:bg-emerald-800/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center transition-colors cursor-pointer"
                        title="Duplicate this stage"
                      >
                        <Plus className="w-3 h-3" />
                      </button>

                      {/* Delete / Remove button */}
                      <button
                        onClick={e => {
                          e.stopPropagation();
                          handleDeleteSection(stage.key, stage.title, !!stage.isDuplicate, stage.originalKey);
                        }}
                        className="w-5 h-5 rounded-full bg-rose-100 hover:bg-rose-200 dark:bg-rose-900/40 dark:hover:bg-rose-800/60 text-rose-500 dark:text-rose-400 flex items-center justify-center transition-colors cursor-pointer"
                        title={stage.isDuplicate ? "Remove duplicate stage" : "Delete this section"}
                      >
                        {stage.isDuplicate ? <Minus className="w-3 h-3" /> : <Trash2 className="w-2.5 h-2.5" />}
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* + Add Section / Stage Button */}
          <button
            type="button"
            onClick={() => {
              setNewSectionTitle('');
              setShowAddSectionModal(true);
            }}
            className="w-full mt-6 py-2.5 px-3 rounded-xl border border-dashed border-emerald-400 dark:border-emerald-700 bg-emerald-50/50 hover:bg-emerald-100/70 dark:bg-emerald-950/20 dark:hover:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-xs font-bold transition-all flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs"
          >
            <Plus className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" />
            <span>+ Add Section / Stage</span>
          </button>
        </div>
      </div>

      {/* Right Content Area */}
      <div className="flex-1 flex flex-col bg-white dark:bg-slate-900">
        {activeStage ? (
          <div className="p-6 md:p-8 flex-1 flex flex-col">
            {/* Right panel header — editable for copied and regular stages */}
            <div className="mb-6 border-b border-slate-100 dark:border-slate-800 pb-4 flex flex-wrap items-center justify-between gap-3">
              {editingTitleId === activeStage.key ? (
                // Inline editable title input
                <div className="flex items-center gap-2 flex-1 max-w-xl">
                  <input
                    ref={titleInputRef}
                    type="text"
                    value={editingTitleValue}
                    onChange={e => handleTitleChange(e.target.value, activeStage.originalKey || activeStage.key, activeStage.key)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') handleTitleBlur();
                      if (e.key === 'Escape') setEditingTitleId(null);
                    }}
                    placeholder="Enter section heading..."
                    className="flex-1 text-lg font-extrabold text-slate-900 dark:text-white bg-slate-50 dark:bg-slate-800 px-3 py-1.5 rounded-xl border-2 border-emerald-500 outline-none"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={handleTitleBlur}
                    className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-xs cursor-pointer"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditingTitleId(null)}
                    className="px-3.5 py-1.5 bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-300 text-xs font-bold rounded-xl cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-2.5 flex-1 min-w-0">
                  <h2 className="text-xl font-extrabold text-slate-800 dark:text-slate-100 uppercase tracking-wide truncate">
                    {activeStage.title}
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingTitleId(activeStage.key);
                      setEditingTitleValue(activeStage.title);
                      setTimeout(() => titleInputRef.current?.focus(), 30);
                    }}
                    className="px-2.5 py-1 rounded-xl bg-slate-100 hover:bg-emerald-50 dark:bg-slate-800 dark:hover:bg-emerald-950 text-slate-600 hover:text-emerald-700 dark:text-slate-300 text-xs font-bold transition-all flex items-center gap-1 border border-slate-200 dark:border-slate-700 shadow-2xs cursor-pointer shrink-0"
                    title="Rename Section Heading"
                  >
                    <Pencil className="w-3.5 h-3.5 text-emerald-600" />
                    <span>Rename Heading</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDeleteSection(activeStage.key, activeStage.title, !!activeStage.isDuplicate, activeStage.originalKey)}
                    className="px-2.5 py-1 rounded-xl bg-slate-100 hover:bg-rose-50 dark:bg-slate-800 dark:hover:bg-rose-950/40 text-slate-500 hover:text-rose-600 dark:text-slate-400 text-xs font-bold transition-all flex items-center gap-1 border border-slate-200 dark:border-slate-700 shadow-2xs cursor-pointer shrink-0"
                    title="Delete this Section"
                  >
                    <Trash2 className="w-3.5 h-3.5 text-rose-500" />
                    <span>Delete Section</span>
                  </button>
                </div>
              )}

              {/* Action Buttons on Right: + Add Question to this Section */}
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setNewFieldLabel('');
                    setNewFieldUnit('');
                    setNewFieldChoices('');
                    setNewFieldType('select');
                    setShowAddFieldModal(true);
                  }}
                  className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-1.5 cursor-pointer shrink-0"
                  title={`Add a new question directly to "${activeStage.title}"`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>+ Add Question to Section</span>
                </button>
              </div>
            </div>

            {/* Top Smart OEM / Yard Preset Auto-Fill Banner */}
            {(activeStage.type === 'spec' || activeStage.type === 'spec_dup') && activeSection && (
              <div className="mb-6 p-4 rounded-2xl bg-gradient-to-r from-emerald-950 via-slate-900 to-teal-950 text-white shadow-lg border border-emerald-500/30 flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center shrink-0">
                    <Sparkles className="w-5 h-5 text-emerald-400 animate-pulse" />
                  </div>
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-extrabold tracking-wide uppercase text-emerald-300">
                        {spec.moduleType === 'HT_Yard_Common'
                          ? 'Substation Yard Infrastructure & Compliance Auto-Fill'
                          : `Smart ${spec.title || 'Equipment'} Model Catalog Auto-Fill`}
                      </h3>
                      <span className="px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-emerald-500/30 text-emerald-200 border border-emerald-400/30">
                        ⚡ 1-Click
                      </span>
                    </div>
                    <p className="text-xs text-slate-300">
                      {spec.moduleType === 'HT_Yard_Common'
                        ? 'Instantly populate standard yard specifications (2.4m GI Fencing, 40mm Jelly gravel, CEA Danger Boards, BDV oil test & CEIG reports).'
                        : 'Instantly populate technical specs (Voltage, Capacity, Breaking current, Relays, Lifespan, Insulation) for Cummins, ABB, Schneider, Siemens & Kirloskar.'}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setCatalogCategoryFilter(spec.moduleType === 'HT_Yard_Common' ? 'YARD_COMMON' : spec.moduleType === 'RMU' ? 'RMU' : spec.moduleType === 'Transformer' ? 'TRANSFORMER' : 'ALL');
                    setShowCatalogModal(true);
                  }}
                  className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs rounded-xl shadow-md transition-all flex items-center gap-2 shrink-0 cursor-pointer"
                >
                  <Cpu className="w-4 h-4" />
                  {spec.moduleType === 'HT_Yard_Common' ? 'Select Substation Yard Preset' : 'Browse 60+ OEM Models Database'}
                </button>
              </div>
            )}

            {(activeStage.type === 'spec' || activeStage.type === 'spec_dup') && activeSection ? (
              <div>
                <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-6">
                {activeSection.fields.map((field, itemIdx) => {
                // For duplicated stages, namespace the responses by the duplicate's unique key
                const instancePrefix = activeStage.isDuplicate ? `${equipmentInstanceId}_${activeStage.key}` : `${equipmentInstanceId}_${activeSection!.sectionKey}`;
                const itemKey = `${instancePrefix}_${field.key}`;
                const currentResponse: HTAuditResponse = responses[itemKey] || {
                  auditId: equipmentInstanceId || 'audit',
                  equipmentInstanceId: equipmentInstanceId !== 'site' ? equipmentInstanceId : undefined,
                  moduleType: spec.moduleType,
                  sectionKey: activeSection.sectionKey,
                  itemNumber: itemIdx + 1,
                  fieldKey: field.key,
                  fieldLabel: field.label,
                  responseValue: '',
                  remarks: '',
                  photoUrls: [],
                  isNotApplicable: false
                };

                let optionsList: string[] = [];
                const primaryCategory = (field.optionsCategory || resolveCategoryForModule(spec.moduleType) || 'RMUMD') as string;
                const targetFieldKey = field.optionsFieldKey || (field.isManufacturerField ? 'mfr_name' : field.key);

                // 1. Direct match in field's specified category or module category
                const categoryOptions = masterOptionsMap[primaryCategory] || masterOptionsMap[spec.moduleType] || [];
                let matching = categoryOptions.filter(o => (o.fieldKey === targetFieldKey || o.fieldKey === field.key) && o.isActive !== false);

                // 2. Fallback search across all loaded categories in masterOptionsMap if no match in primary category
                if (matching.length === 0) {
                  for (const catKey of Object.keys(masterOptionsMap)) {
                    const catOpts = masterOptionsMap[catKey] || [];
                    const found = catOpts.filter(o => (o.fieldKey === targetFieldKey || o.fieldKey === field.key) && o.isActive !== false);
                    if (found.length > 0) {
                      matching = found;
                      break;
                    }
                  }
                }

                if (matching.length > 0) {
                  optionsList = matching.map(o => o.optionValue);
                } else {
                  const fallback = categoryOptions.filter(o => o.fieldKey === 'generic' && o.isActive !== false);
                  optionsList = fallback.map(o => o.optionValue);
                }
                const cleanOptionsList = Array.from(
                  new Set(
                    optionsList
                      .map(opt => (opt || '').trim())
                      .filter(Boolean)
                      .map(opt => (opt.toLowerCase() === 'other' ? 'Other — Specify in Remarks' : opt))
                  )
                );

                return (
                  <div key={field.key} id={`ht-audit-field-${field.key}`} className="flex flex-col p-4 rounded-xl border border-slate-100 dark:border-slate-800/60 bg-slate-50/30 dark:bg-slate-800/20 shadow-[0_2px_4px_rgba(0,0,0,0.01)] hover:shadow-md transition-shadow">
                    <div className="flex items-start justify-between gap-3 mb-4">
                      <div className="flex items-center gap-1.5 flex-1 min-w-0">
                        <label className="text-sm font-bold text-slate-800 dark:text-slate-200 leading-snug truncate">
                          {field.label}
                        </label>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        {/* + Add Follow-up Sub-Question inside this Card */}
                        <button
                          type="button"
                          onClick={() => {
                            setTargetParentField({
                              key: field.key,
                              label: field.label,
                              sectionKey: activeSection.sectionKey,
                              sectionTitle: activeStage.title
                            });
                            setShowAddSubQuestionModal(true);
                          }}
                          className="p-1.5 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950 text-slate-500 hover:text-emerald-600 transition-colors border border-slate-200/60 dark:border-slate-700/60 cursor-pointer"
                          title={`+ Add Follow-up Question inside "${field.label}"`}
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>

                        {/* Duplicate Question / Add Multiple Units (e.g. Fire Extinguishers Unit 2, Unit 3) */}
                        <button
                          type="button"
                          onClick={() => {
                            const rawTitle = field.label.replace(/\s*\(Unit\s*\d+\)$/i, '').trim();
                            const existingCount = activeSection.fields.filter(f => f.key.startsWith(field.key.replace(/_unit_\d+$/, '')) || f.label.toLowerCase().includes(rawTitle.toLowerCase())).length;
                            const defaultLabel = `${rawTitle} (Unit ${existingCount + 1})`;
                            setDuplicatingField({
                              field,
                              sectionKey: activeSection.sectionKey,
                              sectionTitle: activeStage.title,
                              newLabel: defaultLabel
                            });
                          }}
                          className="p-1.5 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950 text-slate-500 hover:text-emerald-600 transition-colors border border-slate-200/60 dark:border-slate-700/60 cursor-pointer"
                          title={`Duplicate "${field.label}" to add multiple units (e.g. Unit 2, Unit 3)`}
                        >
                          <Copy className="w-3.5 h-3.5" />
                        </button>

                        {/* Edit Field Question Button */}
                        <button
                          type="button"
                          onClick={() => {
                            setEditingField({
                              sectionKey: activeSection.sectionKey,
                              sectionTitle: activeStage.title,
                              fieldKey: field.key,
                              fieldLabel: field.label,
                              fieldType: field.type || 'text',
                              unit: field.unit || '',
                              placeholder: field.placeholder || '',
                              optionsCategory: field.optionsCategory,
                              optionsFieldKey: field.optionsFieldKey,
                              isCustom: field.isCustom
                            });
                          }}
                          className="p-1.5 rounded-lg hover:bg-emerald-50 dark:hover:bg-emerald-950 text-slate-500 hover:text-emerald-600 transition-colors border border-slate-200/60 dark:border-slate-700/60 cursor-pointer"
                          title={`Edit Question "${field.label}"`}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>

                        {/* Delete Field Question Button */}
                        <button
                          type="button"
                          onClick={() => handleDeleteFieldFromSection(field.key, field.label)}
                          className="p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950 text-slate-500 hover:text-rose-600 transition-colors border border-slate-200/60 dark:border-slate-700/60 cursor-pointer"
                          title={`Delete Question "${field.label}"`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>

                        {/* Mark N/A checkbox */}
                        <label className="flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 cursor-pointer font-medium pt-0.5 ml-1">
                          <input
                            type="checkbox"
                            checked={currentResponse.isNotApplicable || false}
                            onChange={(e) => {
                              const isNA = e.target.checked;
                              onChangeResponse(itemKey, {
                                ...currentResponse,
                                isNotApplicable: isNA
                              });
                            }}
                            className="rounded text-emerald-600 focus:ring-emerald-500/20 w-3.5 h-3.5"
                          />
                        </label>
                      </div>
                    </div>

                    {!currentResponse.isNotApplicable ? (
                      <div className="flex-1 flex flex-col space-y-4">
                        {/* Input Selector */}
                        <div>
                          <div className="flex items-center justify-between mb-1.5">
                            <span className="block text-[11px] font-bold text-slate-500 dark:text-slate-500 uppercase tracking-wider">
                              Observation / Value {field.unit ? `(${field.unit})` : ''}
                            </span>
                            {field.isCustom && (
                              <span className="text-[11px] font-bold text-emerald-600 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/50 px-1.5 py-0.5 rounded border border-emerald-200/50">
                                Custom
                              </span>
                            )}
                          </div>

                          {field.type === 'gps_location' ? (
                            <div className="space-y-2">
                              {currentResponse.responseValue ? (
                                <div className="p-3 bg-emerald-50 dark:bg-emerald-950/40 rounded-xl border border-emerald-200 dark:border-emerald-800/60 space-y-1.5">
                                  <div className="flex items-center justify-between">
                                    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-600 text-white">
                                      <MapPin className="w-3 h-3" /> Geo-Tagged Verified
                                    </span>
                                    <button
                                      type="button"
                                      onClick={() => handleFetchGpsLocation(itemKey, field.label, currentResponse)}
                                      disabled={fetchingGpsKey === itemKey}
                                      className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 hover:underline flex items-center gap-1"
                                    >
                                      <RefreshCw className={`w-3 h-3 ${fetchingGpsKey === itemKey ? 'animate-spin' : ''}`} />
                                      Re-Fetch
                                    </button>
                                  </div>
                                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-200 leading-relaxed">
                                    {currentResponse.responseValue}
                                  </div>
                                  <div className="flex items-center justify-between pt-1 border-t border-emerald-200/60 dark:border-emerald-800/40 text-[11px] text-slate-500">
                                    <span>High Precision GPS Sensor</span>
                                    <a
                                      href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(currentResponse.responseValue.split('|')[0] || currentResponse.responseValue)}`}
                                      target="_blank"
                                      rel="noreferrer"
                                      className="text-emerald-600 dark:text-emerald-400 font-bold hover:underline flex items-center gap-0.5"
                                    >
                                      View Map <ExternalLink className="w-2.5 h-2.5" />
                                    </a>
                                  </div>
                                </div>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => handleFetchGpsLocation(itemKey, field.label, currentResponse)}
                                  disabled={fetchingGpsKey === itemKey}
                                  className="w-full py-3 px-4 bg-gradient-to-r from-rose-500 to-pink-600 hover:from-rose-600 hover:to-pink-700 text-white font-bold rounded-xl text-xs shadow-sm flex items-center justify-center gap-2 transition-all cursor-pointer"
                                >
                                  <MapPin className={`w-4 h-4 ${fetchingGpsKey === itemKey ? 'animate-bounce' : ''}`} />
                                  {fetchingGpsKey === itemKey ? 'Fetching High-Precision Coordinates...' : '📍 Fetch Exact GPS Location (1-Tap)'}
                                </button>
                              )}
                            </div>
                          ) : field.type === 'lifespan_calculator' ? (
                            (() => {
                              const standardYears = parseInt(field.unit || '25', 10) || 25;
                              const { mfgYear, age, rul, percentElapsed, percentRemaining, healthStatus, advisory } = getAssetAgeAndLifespan(standardYears);
                              return (
                                <div className="p-3 bg-amber-50/70 dark:bg-amber-950/30 rounded-xl border border-amber-200/80 dark:border-amber-800/50 space-y-2.5">
                                  <div className="flex items-center justify-between">
                                    <span className="text-xs font-bold text-amber-900 dark:text-amber-200 flex items-center gap-1.5">
                                      <Clock className="w-3.5 h-3.5 text-amber-600" />
                                      Mfg Year: <span className="font-extrabold font-mono text-slate-900 dark:text-white bg-white dark:bg-slate-800 px-1.5 py-0.5 rounded border border-amber-200">{mfgYear}</span>
                                    </span>
                                    <span className={`px-2 py-0.5 rounded-full text-[11px] font-extrabold ${
                                      healthStatus === 'GOOD' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' :
                                      healthStatus === 'WARNING' ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300' :
                                      'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                                    }`}>
                                      {healthStatus === 'GOOD' ? '🟢 Prime Life' : healthStatus === 'WARNING' ? '🟡 Moderate Aging' : '🔴 Critical / EOL'}
                                    </span>
                                  </div>

                                  <div className="grid grid-cols-2 gap-2 text-center">
                                    <div className="p-2 bg-white dark:bg-slate-800 rounded-lg border border-amber-100 dark:border-slate-700">
                                      <span className="text-[11px] text-slate-500 font-bold block uppercase">Asset Age</span>
                                      <span className="text-sm font-extrabold text-slate-800 dark:text-slate-100">{age} Years Old</span>
                                    </div>
                                    <div className="p-2 bg-white dark:bg-slate-800 rounded-lg border border-amber-100 dark:border-slate-700">
                                      <span className="text-[11px] text-slate-500 font-bold block uppercase">Remaining Useful Life</span>
                                      <span className="text-sm font-extrabold text-emerald-600 dark:text-emerald-400">{rul} Years Left</span>
                                    </div>
                                  </div>

                                  {/* Degradation Progress Bar */}
                                  <div>
                                    <div className="flex justify-between text-[11px] font-bold text-slate-500 mb-1">
                                      <span>Lifespan Elapsed: {percentElapsed}%</span>
                                      <span>Design Life: {standardYears} Yrs</span>
                                    </div>
                                    <div className="w-full h-2 bg-slate-200 dark:bg-slate-700 rounded-full overflow-hidden flex">
                                      <div
                                        style={{ width: `${percentElapsed}%` }}
                                        className={`h-full ${
                                          healthStatus === 'GOOD' ? 'bg-emerald-500' :
                                          healthStatus === 'WARNING' ? 'bg-amber-500' : 'bg-rose-600'
                                        }`}
                                      />
                                    </div>
                                  </div>

                                  <p className="text-[11px] text-amber-900/80 dark:text-amber-300/80 italic leading-relaxed">
                                    {advisory}
                                  </p>
                                </div>
                              );
                            })()
                          ) : field.type === 'model_catalog_autofill' ? (
                            <div className="space-y-2">
                              <select
                                value={currentResponse.responseValue || ''}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  onChangeResponse(itemKey, {
                                    ...currentResponse,
                                    responseValue: val
                                  });
                                  const found = htEquipmentCatalogService.getModelDetails(val);
                                  if (found) {
                                    handleAutoFillFromModel(found);
                                  }
                                }}
                                className="w-full px-3.5 py-2 border border-indigo-200 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/40 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-600 transition-all"
                              >
                                <option value="">Select or Search OEM Model...</option>
                                {htEquipmentCatalogService.searchCatalog('', spec.moduleType).map((m) => (
                                  <option key={m.id} value={m.modelNumber}>
                                    {m.manufacturer} — {m.modelNumber} ({m.ratingCapacity})
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() => setShowCatalogModal(true)}
                                className="w-full py-2 px-3 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl text-[11px] shadow-sm flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                              >
                                <Sparkles className="w-3.5 h-3.5" />
                                1-Click Auto-Fill Specifications
                              </button>
                            </div>
                          ) : field.type === 'digital_signature' ? (
                            <div className="p-3 bg-slate-50 dark:bg-slate-800/80 rounded-xl border border-slate-200 dark:border-slate-700 space-y-2">
                              <div className="flex items-center justify-between">
                                <span className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                                  <ShieldCheck className="w-4 h-4 text-emerald-600" /> Digital Signoff Stamp
                                </span>
                                {currentResponse.responseValue && (
                                  <span className="text-[11px] font-bold text-emerald-600 bg-emerald-50 dark:bg-emerald-950/50 px-2 py-0.5 rounded">
                                    Signed & Verified
                                  </span>
                                )}
                              </div>
                              <input
                                type="text"
                                placeholder="Enter signing engineer name or PIN..."
                                value={currentResponse.responseValue || ''}
                                onChange={(e) =>
                                  onChangeResponse(itemKey, {
                                    ...currentResponse,
                                    responseValue: e.target.value,
                                    remarks: currentResponse.remarks || `Digitally attested on ${new Date().toLocaleDateString()}`
                                  })
                                }
                                className="w-full px-3 py-1.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-white rounded-lg text-xs"
                              />
                            </div>
                          ) : field.type === 'boolean' ? (
                            <select
                              value={currentResponse.responseValue || 'Yes'}
                              onChange={(e) => {
                                const val = e.target.value;
                                onChangeResponse(itemKey, {
                                  ...currentResponse,
                                  responseValue: val
                                });
                                if (onLogAction) {
                                  onLogAction({
                                    actionType: 'EDIT',
                                    target: field.label,
                                    details: `Updated "${field.label}" = "${val}"`
                                  });
                                }
                              }}
                              className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all"
                            >
                              <option value="Yes">Yes / Compliant</option>
                              <option value="No">No / Non-Compliant</option>
                              <option value="Details Not Available">Details Not Available</option>
                            </select>
                          ) : field.type === 'select' || field.type === 'searchable_select' || field.type === 'cascading_select' ? (
                            <select
                              value={currentResponse.responseValue || ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                onChangeResponse(itemKey, {
                                  ...currentResponse,
                                  responseValue: val
                                });
                                if (onLogAction) {
                                  onLogAction({
                                    actionType: 'EDIT',
                                    target: field.label,
                                    details: `Selected "${val}" for "${field.label}"`
                                  });
                                }
                              }}
                              className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all"
                            >
                              <option value="">Select option...</option>
                              {cleanOptionsList.map((opt, i) => (
                                <option key={i} value={opt}>
                                  {opt}
                                </option>
                              ))}
                              {!cleanOptionsList.some(opt => opt.toLowerCase().includes('other')) && (
                                <option value="Other — Specify in Remarks">Other — Specify in Remarks</option>
                              )}
                            </select>
                          ) : field.type === 'date' ? (
                            <HTDatePickerInput
                              value={currentResponse.responseValue || ''}
                              onChange={(val) =>
                                onChangeResponse(itemKey, {
                                  ...currentResponse,
                                  responseValue: val
                                })
                              }
                            />
                          ) : field.type === 'time' ? (
                            <HTTimePickerInput
                              value={currentResponse.responseValue || ''}
                              onChange={(val) =>
                                onChangeResponse(itemKey, {
                                  ...currentResponse,
                                  responseValue: val
                                })
                              }
                            />
                          ) : field.type === 'datetime' ? (
                            <HTDateTimePickerInput
                              value={currentResponse.responseValue || ''}
                              onChange={(val) =>
                                onChangeResponse(itemKey, {
                                  ...currentResponse,
                                  responseValue: val
                                })
                              }
                            />
                          ) : field.type === 'number' ? (
                            <div className="relative">
                              <input
                                type="number"
                                step="any"
                                placeholder={field.placeholder || `Enter number in ${field.unit || 'units'}...`}
                                value={currentResponse.responseValue || ''}
                                onChange={(e) =>
                                  onChangeResponse(itemKey, {
                                    ...currentResponse,
                                    responseValue: e.target.value
                                  })
                                }
                                className="w-full pl-3.5 pr-12 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all"
                              />
                              {field.unit && (
                                <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500 bg-slate-100 dark:bg-slate-700 px-1.5 py-0.5 rounded">
                                  {field.unit}
                                </span>
                              )}
                            </div>
                          ) : field.type === 'textarea' ? (
                            <textarea
                              rows={2}
                              placeholder={field.placeholder || 'Enter observation or detailed remarks...'}
                              value={currentResponse.responseValue || ''}
                              onChange={(e) =>
                                onChangeResponse(itemKey, {
                                  ...currentResponse,
                                  responseValue: e.target.value
                                })
                              }
                              className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all resize-y"
                            />
                          ) : field.type === 'photo' ? (
                            <div className="p-2.5 bg-cyan-50/60 dark:bg-cyan-950/30 rounded-xl border border-cyan-200/60 dark:border-cyan-800/40 flex items-center justify-between text-xs text-cyan-800 dark:text-cyan-300">
                              <span className="font-semibold flex items-center gap-1.5">
                                <Image className="w-4 h-4 text-cyan-600" /> Photo Capture Required
                              </span>
                              <span className="text-[11px] font-bold">
                                {currentResponse.photoUrls?.length || 0} attached
                              </span>
                            </div>
                          ) : (
                            <input
                              type="text"
                              placeholder={field.placeholder || 'Enter observation / value...'}
                              value={currentResponse.responseValue || ''}
                              onChange={(e) =>
                                onChangeResponse(itemKey, {
                                  ...currentResponse,
                                  responseValue: e.target.value
                                })
                              }
                              className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all"
                            />
                          )}
                        </div>

                        {/* Sub-Questions & Follow-up Details (e.g. Status, Time in Sec, CT parameters, etc.) */}
                        {(() => {
                          const seenSubKeys = new Set<string>();
                          const uniqueSubFields = (field.subFields || []).filter(sf => {
                            if (!sf.key || seenSubKeys.has(sf.key)) return false;
                            seenSubKeys.add(sf.key);
                            return true;
                          });

                          if (uniqueSubFields.length === 0) return null;

                          return (
                            <div className="pt-3 border-t border-slate-100 dark:border-slate-800/80 space-y-3">
                              <div className="flex items-center justify-between">
                                <span className="text-[11px] font-bold text-slate-500 dark:text-slate-500 uppercase tracking-wider flex items-center gap-1.5">
                                  <Layers className="w-3 h-3 text-emerald-600 dark:text-emerald-400" />
                                  Follow-up Questions & Details ({uniqueSubFields.length})
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setTargetParentField({
                                      key: field.key,
                                      label: field.label,
                                      sectionKey: activeSection.sectionKey,
                                      sectionTitle: activeStage.title
                                    });
                                    setShowAddSubQuestionModal(true);
                                  }}
                                  className="text-[11px] font-bold text-emerald-600 hover:text-emerald-700 dark:text-emerald-400 hover:underline flex items-center gap-1 cursor-pointer"
                                >
                                  <Plus className="w-3 h-3" /> Add Detail
                                </button>
                              </div>

                              <div className="space-y-3">
                                {uniqueSubFields.map((subField, sIdx) => {
                                  const subItemKey = `${instancePrefix}_${subField.key}`;
                                  const subResponse: HTAuditResponse = responses[subItemKey] || {
                                    auditId: equipmentInstanceId || 'audit',
                                    equipmentInstanceId: equipmentInstanceId !== 'site' ? equipmentInstanceId : undefined,
                                    moduleType: spec.moduleType,
                                    sectionKey: activeSection.sectionKey,
                                    itemNumber: sIdx + 1,
                                    fieldKey: subField.key,
                                    fieldLabel: subField.label,
                                    responseValue: '',
                                    remarks: '',
                                    photoUrls: [],
                                    isNotApplicable: false
                                  };

                                  // Resolve options for sub-field
                                  const subPrimaryCat = (subField.optionsCategory || primaryCategory) as string;
                                  const subTargetFieldKey = subField.optionsFieldKey || subField.key;
                                  let subOptions: string[] = [];
                                  const subCatOpts = masterOptionsMap[subPrimaryCat] || masterOptionsMap[spec.moduleType] || [];
                                  let subMatching = subCatOpts.filter(o => (o.fieldKey === subTargetFieldKey || o.fieldKey === subField.key) && o.isActive !== false);

                                  if (subMatching.length === 0) {
                                    for (const catK of Object.keys(masterOptionsMap)) {
                                      const cOpts = masterOptionsMap[catK] || [];
                                      const found = cOpts.filter(o => (o.fieldKey === subTargetFieldKey || o.fieldKey === subField.key) && o.isActive !== false);
                                      if (found.length > 0) {
                                        subMatching = found;
                                        break;
                                      }
                                    }
                                  }

                                  if (subMatching.length > 0) {
                                    subOptions = subMatching.map(o => o.optionValue);
                                  } else if (subField.options && subField.options.length > 0) {
                                    subOptions = subField.options;
                                  }

                                  const cleanSubOptions = Array.from(
                                    new Set(
                                      subOptions
                                        .map(o => (o || '').trim())
                                        .filter(Boolean)
                                        .map(o => (o.toLowerCase() === 'other' ? 'Other — Specify in Remarks' : o))
                                    )
                                  );

                                   const isDateQuestion = subField.type === 'date' || (!subField.type && /date|due|expiry|refill/i.test(subField.label));
                                   const isTimeQuestion = subField.type === 'time';
                                   const isDateTimeQuestion = subField.type === 'datetime';
                                   const isNumberQuestion = subField.type === 'number';
                                   const isBooleanQuestion = subField.type === 'boolean';
                                   const isSelectType = (subField.type === 'select' || subField.type === 'searchable_select' || (!subField.type && cleanSubOptions.length > 0 && !isDateQuestion)) && !isDateQuestion && !isTimeQuestion && !isDateTimeQuestion && !isNumberQuestion && !isBooleanQuestion;

                                   return (
                                     <div key={subField.key} id={`ht-audit-sub-field-${subField.key}`} className="space-y-1">
                                       <div className="flex items-center justify-between">
                                         <span className="block text-[11px] font-bold text-slate-500 dark:text-slate-500 uppercase tracking-wider">
                                           {subField.label}
                                         </span>
                                         <div className="flex items-center gap-1">
                                           <button
                                             type="button"
                                             onClick={() => {
                                               setEditingField({
                                                 sectionKey: activeSection.sectionKey,
                                                 sectionTitle: activeStage.title,
                                                 fieldKey: subField.key,
                                                 fieldLabel: subField.label,
                                                 fieldType: subField.type || (isDateQuestion ? 'date' : cleanSubOptions.length > 0 ? 'select' : 'text'),
                                                 unit: subField.unit || '',
                                                 placeholder: subField.placeholder || '',
                                                 optionsCategory: subField.optionsCategory || primaryCategory,
                                                 optionsFieldKey: subField.optionsFieldKey || subField.key,
                                                 parentFieldKey: field.key,
                                                 isCustom: true
                                               });
                                             }}
                                             className="p-1 rounded-md text-slate-300 hover:text-emerald-600 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
                                             title={`Edit follow-up question "${subField.label}"`}
                                           >
                                             <Pencil className="w-3 h-3" />
                                           </button>
                                           <button
                                             type="button"
                                             onClick={() => handleDeleteSubQuestion(subField.key, subField.label)}
                                             className="p-1 rounded-md text-slate-300 hover:text-rose-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
                                             title={`Remove follow-up question "${subField.label}"`}
                                           >
                                             <Trash2 className="w-3 h-3" />
                                           </button>
                                         </div>
                                       </div>

                                       {isSelectType ? (
                                         <select
                                           value={subResponse.responseValue || ''}
                                           onChange={(e) => {
                                             const val = e.target.value;
                                             onChangeResponse(subItemKey, {
                                               ...subResponse,
                                               responseValue: val
                                             });
                                             if (onLogAction) {
                                               onLogAction({
                                                 actionType: 'EDIT',
                                                 target: `${field.label} → ${subField.label}`,
                                                 details: `Selected "${val}" for "${subField.label}"`
                                               });
                                             }
                                           }}
                                           className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all"
                                         >
                                           <option value="">Select option...</option>
                                           {cleanSubOptions.map((opt, optIdx) => (
                                             <option key={optIdx} value={opt}>
                                               {opt}
                                             </option>
                                           ))}
                                           {!cleanSubOptions.some(opt => opt.toLowerCase().includes('other')) && cleanSubOptions.length > 0 && (
                                             <option value="Other — Specify in Remarks">Other — Specify in Remarks</option>
                                           )}
                                         </select>
                                       ) : isNumberQuestion ? (
                                         <div className="relative">
                                           <input
                                             type="number"
                                             step="any"
                                             placeholder={subField.placeholder || `Enter number${subField.unit ? ` in ${subField.unit}` : ''}...`}
                                             value={subResponse.responseValue || ''}
                                             onChange={(e) =>
                                               onChangeResponse(subItemKey, {
                                                 ...subResponse,
                                                 responseValue: e.target.value
                                               })
                                             }
                                             className="w-full pl-3.5 pr-12 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all"
                                           />
                                           {subField.unit && (
                                             <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-500 bg-slate-100 dark:bg-slate-700 px-1.5 py-0.5 rounded">
                                               {subField.unit}
                                             </span>
                                           )}
                                         </div>
                                       ) : isDateQuestion ? (
                                         <HTDatePickerInput
                                           value={subResponse.responseValue || ''}
                                           onChange={(val) =>
                                             onChangeResponse(subItemKey, {
                                               ...subResponse,
                                               responseValue: val
                                             })
                                           }
                                         />
                                       ) : isTimeQuestion ? (
                                         <HTTimePickerInput
                                           value={subResponse.responseValue || ''}
                                           onChange={(val) =>
                                             onChangeResponse(subItemKey, {
                                               ...subResponse,
                                               responseValue: val
                                             })
                                           }
                                         />
                                       ) : isDateTimeQuestion ? (
                                         <HTDateTimePickerInput
                                           value={subResponse.responseValue || ''}
                                           onChange={(val) =>
                                             onChangeResponse(subItemKey, {
                                               ...subResponse,
                                               responseValue: val
                                             })
                                           }
                                         />
                                       ) : isBooleanQuestion ? (
                                         <div className="flex items-center gap-3 py-1">
                                           {['Yes / Compliant', 'No / Defect', 'N/A'].map((bVal) => (
                                             <label key={bVal} className="flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-300 cursor-pointer">
                                               <input
                                                 type="radio"
                                                 name={`sub_radio_${subItemKey}`}
                                                 checked={subResponse.responseValue === bVal}
                                                 onChange={() =>
                                                   onChangeResponse(subItemKey, {
                                                     ...subResponse,
                                                     responseValue: bVal
                                                   })
                                                 }
                                                 className="text-emerald-600 focus:ring-emerald-500/20 w-3.5 h-3.5"
                                               />
                                               <span>{bVal}</span>
                                             </label>
                                           ))}
                                         </div>
                                       ) : (
                                         <input
                                           type="text"
                                           placeholder={subField.placeholder || `Enter ${subField.label.toLowerCase()}...`}
                                           value={subResponse.responseValue || ''}
                                           onChange={(e) =>
                                             onChangeResponse(subItemKey, {
                                               ...subResponse,
                                               responseValue: e.target.value
                                             })
                                           }
                                           className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all"
                                         />
                                       )}
                                     </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })()}

                        {/* Remarks */}
                        <div>
                          <span className="block text-[11px] font-bold text-slate-500 dark:text-slate-500 uppercase tracking-wider mb-1.5">Remarks</span>
                          <input
                            type="text"
                            placeholder="Add specific remarks..."
                            value={currentResponse.remarks || ''}
                            onChange={(e) =>
                              onChangeResponse(itemKey, {
                                ...currentResponse,
                                remarks: e.target.value
                              })
                            }
                            className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800/80 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:bg-white focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 transition-all"
                          />
                        </div>

                        {/* Photo */}
                        <div className="mt-auto pt-2">
                          <HTPhotoCaptureWidget
                            photos={currentResponse.photoUrls || []}
                            onChange={(photos) =>
                              onChangeResponse(itemKey, {
                                ...currentResponse,
                                photoUrls: photos
                              })
                            }
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="p-3 mt-2 bg-slate-100/60 dark:bg-slate-800/40 rounded-xl text-xs text-slate-500 dark:text-slate-400 font-medium flex items-center gap-2">
                        <HelpCircle className="w-4 h-4 text-slate-500" />
                        <span>Item marked Not Applicable for this equipment instance.</span>
                      </div>
                    )}
                  </div>
                );
              })}
              </div>

              {/* Bottom Add Question Banner for Active Section */}
              <div className="mt-8 p-4 rounded-2xl border-2 border-dashed border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 bg-slate-50/50 dark:bg-slate-900/50">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-2xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-extrabold shrink-0 border border-emerald-200/50">
                    <Plus className="w-5 h-5" />
                  </div>
                  <div>
                    <h4 className="text-xs font-extrabold text-slate-800 dark:text-slate-200">
                      Need another question or checklist point in {activeStage.title}?
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Add custom questions, breaker details, ratings, or dropdown lists directly to this section.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setNewFieldLabel('');
                    setNewFieldUnit('');
                    setNewFieldChoices('');
                    setNewFieldType('select');
                    setShowAddFieldModal(true);
                  }}
                  className="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shadow-xs transition-all flex items-center gap-1.5 shrink-0 cursor-pointer w-full sm:w-auto justify-center"
                >
                  <Plus className="w-3.5 h-3.5" /> + Add Question to Section
                </button>
              </div>
            </div>
            ) : (activeStage.type === 'custom' || activeStage.type === 'custom_dup') ? (
              <div className="w-full">
                {activeStage.content}
              </div>
            ) : (
              <div className="p-12 text-center text-slate-500 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-2">
                <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto" />
                <p className="font-bold text-sm text-slate-700 dark:text-slate-300">
                  No questions found for this stage.
                </p>
                <p className="text-xs text-slate-500">
                  Click "+ Add Question to Section" below to start configuring items.
                </p>
              </div>
            )}

            {/* Next Button / Footer */}
            {activeStageIndex < allStages.length - 1 && (
              <div className="mt-8 pt-6 border-t border-slate-100 dark:border-slate-800 flex justify-end">
                <button
                  onClick={handleNextSection}
                  className="px-6 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-full text-sm font-bold shadow-md hover:shadow-lg transition-all"
                >
                  Next Section
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="p-8 flex items-center justify-center flex-1 text-slate-500">
            Select a section to begin
          </div>
        )}
      </div>

      {/* 40+ OEM EQUIPMENT CATALOG SELECTION MODAL */}
      {showCatalogModal && (
        <div ref={showCatalogModalDialogRef} className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-2xl w-full shadow-2xl space-y-4 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-600 flex items-center justify-center">
                  <Sparkles className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                    Master Equipment Specification Catalog
                  </h2>
                  <p className="text-xs text-slate-500">
                    Select any OEM model to auto-populate all engineering ratings in 1-click
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowCatalogModal(false)}
                className="text-slate-500 hover:text-slate-600 dark:hover:text-slate-200 p-1.5 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Filter toolbar */}
            <div className="flex flex-col sm:flex-row gap-2">
              <div className="relative flex-1">
                <input
                  type="text"
                  placeholder="Search by Cummins 500kVA, ABB SafeRing, Schneider, Kirloskar..."
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  className="w-full pl-3.5 pr-8 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600"
                />
                {catalogSearch && (
                  <button onClick={() => setCatalogSearch('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500">
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <select
                value={catalogCategoryFilter}
                onChange={(e) => setCatalogCategoryFilter(e.target.value)}
                className="px-3 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold"
              >
                <option value="ALL">All Categories</option>
                <option value="YARD_COMMON">🏞️ Yard Infrastructure & HIRA Presets (11kV / 33kV / Tech Park)</option>
                <option value="DG_SET">⚡ DG Sets (Cummins, Kirloskar, CAT)</option>
                <option value="RMU">🔄 Ring Main Units (ABB, Schneider, Siemens)</option>
                <option value="TRANSFORMER">⚡ Transformers (Oil & Dry Type)</option>
                <option value="HT_PANEL">🛡️ HT/LT Breakers & Panels</option>
                <option value="LT_KIOSK">📦 LT Feeder Pillars</option>
              </select>
            </div>

            {/* Catalog Items Grid */}
            <div className="flex-1 overflow-y-auto space-y-2.5 pr-1 max-h-[50vh]">
              {htEquipmentCatalogService.searchCatalog(catalogSearch, catalogCategoryFilter).map((item) => (
                <div
                  key={item.id}
                  className="p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-800/60 hover:border-emerald-500 dark:hover:border-emerald-500 hover:shadow-md transition-all flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-extrabold text-slate-900 dark:text-white">
                        {item.modelNumber}
                      </span>
                      <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                        {item.ratingCapacity}
                      </span>
                      <span className="px-2 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                        {item.manufacturer}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 flex items-center gap-3 flex-wrap">
                      <span>⚡ {item.ratedVoltage}</span>
                      {item.breakingCapacity && <span>🛡️ {item.breakingCapacity}</span>}
                      {item.insulationMedium && <span>🧪 {item.insulationMedium}</span>}
                      <span>⏳ {item.standardLifeSpanYears} Yrs Lifespan</span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleAutoFillFromModel(item)}
                    className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-xl shadow-sm transition-all flex items-center gap-1.5 shrink-0 w-full sm:w-auto justify-center cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> 1-Click Auto-Fill
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* EDIT QUESTION / CONFIGURE FIELD MODAL */}
      {editingField && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-lg w-full shadow-2xl space-y-4 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-600 flex items-center justify-center">
                  <Pencil className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                    {editingField.parentFieldKey ? 'Edit Follow-up Question' : 'Edit Question Specification'}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {editingField.parentFieldKey
                      ? 'Customize this follow-up question title, answer format, unit, or choices'
                      : 'Customize the question title, answer format, unit, or choices'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingField(null)}
                className="text-slate-500 hover:text-slate-600 dark:hover:text-slate-200 p-1.5 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveFieldConfig} className="space-y-4 overflow-y-auto pr-1 flex-1">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Question / Checkpoint Label <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={editingField.fieldLabel}
                  onChange={(e) => setEditingField({ ...editingField, fieldLabel: e.target.value })}
                  placeholder="e.g. Incomer MCCB/ACB Rating & Details"
                  className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Answer Format / Type
                  </label>
                  <select
                    value={editingField.fieldType}
                    onChange={(e) => setEditingField({ ...editingField, fieldType: e.target.value })}
                    className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  >
                    <option value="select">🔘 Select from Dropdown List</option>
                    <option value="text">📝 Short Text Input</option>
                    <option value="textarea">📄 Multi-line Detailed Remarks</option>
                    <option value="number">🔢 Number / Measurement Value</option>
                    <option value="date">📅 Calendar Date (DD/MM/YYYY)</option>
                    <option value="time">⏰ Time Picker (HH:MM)</option>
                    <option value="datetime">📅⏰ Date & Time (DD/MM/YYYY HH:MM)</option>
                    <option value="boolean">🔘 Yes / No Switch</option>
                    <option value="photo">📷 Photo Attachment</option>
                    <option value="gps_location">📍 GPS Location Verified</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Unit / Suffix (Optional)
                  </label>
                  <input
                    type="text"
                    value={editingField.unit}
                    onChange={(e) => setEditingField({ ...editingField, unit: e.target.value })}
                    placeholder="e.g. A, V, kVA, Deg C, mm"
                    className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Placeholder Hint (Optional)
                  </label>
                  <input
                    type="text"
                    value={editingField.placeholder || ''}
                    onChange={(e) => setEditingField({ ...editingField, placeholder: e.target.value })}
                    placeholder="e.g. Select ratio..."
                    className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  />
                </div>
              </div>

              {/* If dropdown type: show & manage options */}
              {(editingField.fieldType === 'select' || editingField.fieldType === 'searchable_select') && (
                <div className="p-3.5 bg-slate-50 dark:bg-slate-800/60 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-extrabold text-slate-800 dark:text-slate-200 flex items-center gap-1.5">
                      <Tag className="w-3.5 h-3.5 text-emerald-600" />
                      Dropdown Choices ({fieldModalChoices.length})
                    </span>
                    <span className="text-[11px] text-slate-500">Manage selectable choices</span>
                  </div>

                  {/* List of choices */}
                  <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                    {fieldModalChoices.length === 0 ? (
                      <p className="text-xs text-slate-500 italic py-1">No choices added yet. Add below.</p>
                    ) : (
                      fieldModalChoices.map((opt) => (
                        <div
                          key={opt.id}
                          className="flex items-center justify-between px-2.5 py-1.5 bg-white dark:bg-slate-800 rounded-xl border border-slate-200/80 dark:border-slate-700/80 text-xs text-slate-800 dark:text-slate-200"
                        >
                          <span className="font-semibold">{opt.optionValue}</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              handleDeleteChoiceOption(opt.id, opt.optionValue);
                            }}
                            className="text-slate-500 hover:text-rose-600 p-1.5 rounded-lg hover:bg-rose-50 dark:hover:bg-rose-950/60 transition-colors cursor-pointer"
                            title={`Delete choice "${opt.optionValue}"`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>

                  {/* Quick Add choice input */}
                  <div className="flex items-center gap-2 pt-1 border-t border-slate-200/60 dark:border-slate-700/60">
                    <input
                      type="text"
                      value={quickAddChoiceInput}
                      onChange={(e) => setQuickAddChoiceInput(e.target.value)}
                      placeholder="Type a new choice option..."
                      className="flex-1 px-3 py-1.5 border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs outline-none focus:border-emerald-600"
                    />
                    <button
                      type="button"
                      onClick={handleAddChoiceToField}
                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold rounded-xl shrink-0 cursor-pointer shadow-2xs"
                    >
                      + Add
                    </button>
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setEditingField(null)}
                  className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSavingField}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md cursor-pointer disabled:opacity-50"
                >
                  {isSavingField ? 'Saving...' : 'Save Question Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADD QUESTION TO SECTION MODAL */}
      {showAddFieldModal && (
        <div ref={showAddFieldModalDialogRef} className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-lg w-full shadow-2xl space-y-4 max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-emerald-500/20 text-emerald-600 flex items-center justify-center">
                  <Plus className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
                    Add New Question to Section
                  </h2>
                  <p className="text-xs text-slate-500">
                    Add a new checkpoint directly into <span className="font-bold text-slate-600 dark:text-slate-200">{activeStage.title}</span>
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowAddFieldModal(false)}
                className="text-slate-500 hover:text-slate-600 dark:hover:text-slate-200 p-1.5 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddNewFieldToSection} className="space-y-4 overflow-y-auto pr-1 flex-1">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Question / Checkpoint Label <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={newFieldLabel}
                  onChange={(e) => setNewFieldLabel(e.target.value)}
                  placeholder="e.g. MCCB Breaking Capacity / Make"
                  className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  autoFocus
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Answer Format / Type
                  </label>
                  <select
                    value={newFieldType}
                    onChange={(e) => setNewFieldType(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  >
                    <option value="select">🔘 Select from Dropdown List</option>
                    <option value="text">📝 Short Text Input</option>
                    <option value="textarea">📄 Multi-line Detailed Remarks</option>
                    <option value="number">🔢 Number / Measurement Value</option>
                    <option value="date">📅 Calendar Date (DD/MM/YYYY)</option>
                    <option value="time">⏰ Time Picker (HH:MM)</option>
                    <option value="datetime">📅⏰ Date & Time (DD/MM/YYYY HH:MM)</option>
                    <option value="boolean">🔘 Yes / No Switch</option>
                    <option value="photo">📷 Photo Attachment</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Unit / Suffix (Optional)
                  </label>
                  <input
                    type="text"
                    value={newFieldUnit}
                    onChange={(e) => setNewFieldUnit(e.target.value)}
                    placeholder="e.g. A, V, kVA, mm"
                    className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Placeholder Hint (Optional)
                  </label>
                  <input
                    type="text"
                    value={newFieldPlaceholder}
                    onChange={(e) => setNewFieldPlaceholder(e.target.value)}
                    placeholder="e.g. Select ratio..."
                    className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  />
                </div>
              </div>

              {/* If dropdown type: allow entering initial choices */}
              {(newFieldType === 'select' || newFieldType === 'searchable_select') && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Initial Dropdown Choices (Comma or new-line separated)
                  </label>
                  <textarea
                    rows={3}
                    value={newFieldChoices}
                    onChange={(e) => setNewFieldChoices(e.target.value)}
                    placeholder="e.g. Siemens 630A, ABB 800A, Schneider 1000A, L&T 400A"
                    className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none resize-none"
                  />
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowAddFieldModal(false)}
                  className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isAddingField}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md cursor-pointer disabled:opacity-50"
                >
                  {isAddingField ? 'Adding...' : 'Add Question to Section'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Sub-Question directly inside Question Card Modal */}
      {showAddSubQuestionModal && targetParentField && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fadeIn">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-lg w-full shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <Layers className="w-5 h-5 text-emerald-600" /> Add Follow-up Question
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Adding inside: <strong className="text-emerald-700 dark:text-emerald-300">{targetParentField.label}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddSubQuestionModal(false)}
                className="p-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddNewSubQuestionToField} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Follow-up Question Title / Parameter <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={subQuestionLabel}
                  onChange={(e) => setSubQuestionLabel(e.target.value)}
                  placeholder="e.g. Status, Operating Time in Sec, CT Ratio, Burden..."
                  className="w-full px-3.5 py-2.5 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  autoFocus
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Input / Response Type
                  </label>
                  <select
                    value={subQuestionType}
                    onChange={(e) => setSubQuestionType(e.target.value)}
                    className="w-full px-3 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  >
                    <option value="select">🔘 Select from Dropdown List</option>
                    <option value="text">📝 Short Text Input</option>
                    <option value="number">🔢 Number / Measurement Value</option>
                    <option value="date">📅 Calendar Date (DD/MM/YYYY)</option>
                    <option value="time">⏰ Time Picker (HH:MM)</option>
                    <option value="datetime">📅⏰ Date & Time (DD/MM/YYYY HH:MM)</option>
                    <option value="boolean">🔘 Yes / No Switch</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Unit / Suffix (Optional)
                  </label>
                  <input
                    type="text"
                    value={subQuestionUnit}
                    onChange={(e) => setSubQuestionUnit(e.target.value)}
                    placeholder="e.g. Sec, A, V, VA, mm"
                    className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Placeholder Hint (Optional)
                  </label>
                  <input
                    type="text"
                    value={subQuestionPlaceholder}
                    onChange={(e) => setSubQuestionPlaceholder(e.target.value)}
                    placeholder="e.g. Select ratio..."
                    className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  />
                </div>
              </div>

              {/* If dropdown type: allow entering initial choices */}
              {(subQuestionType === 'select' || subQuestionType === 'searchable_select') && (
                <div>
                  <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                    Dropdown Choices (Comma or new-line separated)
                  </label>
                  <textarea
                    rows={3}
                    value={subQuestionChoices}
                    onChange={(e) => setSubQuestionChoices(e.target.value)}
                    placeholder="e.g. Working, Not Working, Healthy, Tripped"
                    className="w-full px-3.5 py-2 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-medium focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none resize-none"
                  />
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowAddSubQuestionModal(false)}
                  className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isAddingSubQuestion}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md cursor-pointer disabled:opacity-50"
                >
                  {isAddingSubQuestion ? 'Adding...' : `Add Question inside ${targetParentField.label}`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add New Section / Stage Modal */}
      {showAddSectionModal && (
        <div ref={showAddSectionModalDialogRef} className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fadeIn">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-md w-full shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <Layers className="w-5 h-5 text-emerald-600" /> Create New Section / Stage
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Module: <strong className="text-emerald-700 dark:text-emerald-300">{spec.title}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowAddSectionModal(false)}
                className="p-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddNewSection} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  Section Heading / Stage Name <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={newSectionTitle}
                  onChange={(e) => setNewSectionTitle(e.target.value)}
                  placeholder="e.g. Stage 4: HT Cable Terminations & Hi-Pot Testing"
                  className="w-full px-3.5 py-2.5 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  autoFocus
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowAddSectionModal(false)}
                  className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isAddingSection}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md cursor-pointer disabled:opacity-50"
                >
                  {isAddingSection ? 'Creating...' : 'Create Section'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Duplicate Question / Add Unit Modal (e.g. Fire Extinguishers Unit 2, Unit 3) */}
      {duplicatingField && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-4 z-50 animate-fadeIn">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-3xl p-6 max-w-md w-full shadow-2xl space-y-5">
            <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
              <div>
                <h3 className="text-base font-extrabold text-slate-900 dark:text-white flex items-center gap-2">
                  <Copy className="w-5 h-5 text-emerald-600" /> Duplicate Question / Add Unit
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  Clone <strong className="text-emerald-700 dark:text-emerald-300">{duplicatingField.field.label}</strong> with all its follow-up questions
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDuplicatingField(null)}
                className="p-1.5 rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-slate-600 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmDuplicateQuestion} className="space-y-4">
              <div>
                <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1">
                  New Question / Unit Title <span className="text-rose-500">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={duplicatingField.newLabel}
                  onChange={(e) => setDuplicatingField({ ...duplicatingField, newLabel: e.target.value })}
                  placeholder="e.g. Fire Extinguishers (Unit 2) or Fire Extinguisher #2 - Control Room"
                  className="w-full px-3.5 py-2.5 border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-white rounded-xl text-xs font-semibold focus:ring-2 focus:ring-emerald-500/20 focus:border-emerald-600 outline-none"
                  autoFocus
                />
              </div>

              {duplicatingField.field.subFields && duplicatingField.field.subFields.length > 0 && (
                <div className="p-3 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                  <span className="font-bold text-[11px] text-slate-500 uppercase tracking-wider block">
                    Will auto-clone {duplicatingField.field.subFields.length} follow-up questions:
                  </span>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto pt-1">
                    {duplicatingField.field.subFields.map(sf => (
                      <span key={sf.key} className="px-2 py-0.5 bg-white dark:bg-slate-700 rounded-md border border-slate-200 dark:border-slate-600 text-[11px] font-medium text-slate-700 dark:text-slate-200">
                        {sf.label}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setDuplicatingField(null)}
                  className="px-4 py-2 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isDuplicatingField}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold shadow-md cursor-pointer disabled:opacity-50 flex items-center gap-1.5"
                >
                  <Copy className="w-3.5 h-3.5" />
                  {isDuplicatingField ? 'Duplicating...' : 'Duplicate Question & Sub-Questions'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};


