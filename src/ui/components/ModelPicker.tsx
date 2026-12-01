import { Button, Select } from 'antd';
import { RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ModelList, PickerModel } from '../hooks/useModelList';

/**
 * The one model picker of the extension: each model with its price, the recommended ones (best value) on top, then
 * the rest cheapest first; searchable; a model not in the list can be typed and used. Voice and action models use it
 * the same way — only the list differs (useVoiceModels / useActionModels), never mixed.
 */
export function ModelPicker({
  id,
  value,
  onChange,
  list,
  kind,
  placeholder,
  allowClear,
  ariaLabel,
  help = true,
}: {
  id?: string;
  value: string;
  onChange: (id: string) => void;
  list: ModelList;
  /** What the list holds, in the groups' names: “voice models”, “models that can act”. */
  kind: string;
  placeholder?: string;
  allowClear?: boolean;
  ariaLabel?: string;
  /** Say under it what the chosen one is and costs. */
  help?: boolean;
}) {
  const [typed, setTyped] = useState('');
  const chosen = list.models.find((m) => m.id === value);
  const options = useMemo(() => {
    const option = (m: PickerModel) => ({
      value: m.id,
      search: `${m.name} ${m.id}`.toLowerCase(),
      label: (
        <span className="model-pick-option">
          <span className="model-pick-name">{m.name}</span>
          {m.price && <span className={`model-pick-price ${m.odd ? 'odd' : ''}`}>{m.price}</span>}
        </span>
      ),
    });
    const groups: { label: string; options: ReturnType<typeof option>[] }[] = [
      { label: 'Recommended — best value', options: list.models.filter((m) => m.recommended).map(option) },
      { label: `All ${kind} — cheapest first`, options: list.models.filter((m) => !m.recommended).map(option) },
    ].filter((g) => g.options.length);
    // The one chosen before, though the list doesn't have it (now), and a model typed that isn't listed: usable.
    const extra = [value, typed.trim()].filter((v, i, a) => v && a.indexOf(v) === i && !list.models.some((m) => m.id === v));
    if (extra.length) groups.unshift({ label: 'Not in the list', options: extra.map((v) => option({ id: v, name: v, price: '', recommended: false })) });
    return groups;
  }, [list.models, value, typed, kind]);

  return (
    <div className="model-pick">
      <div className="model-pick-row">
        <Select
          id={id}
          className="model-pick-select"
          showSearch
          value={value || undefined}
          placeholder={placeholder}
          onChange={(v: string | undefined) => {
            onChange(v ?? '');
            setTyped('');
          }}
          onSearch={setTyped}
          options={options}
          optionFilterProp="search"
          loading={list.status === 'loading'}
          allowClear={allowClear}
          listHeight={360}
          aria-label={ariaLabel}
          notFoundContent={list.status === 'loading' ? 'Fetching the list…' : 'No model by that name'}
        />
        <Button icon={<RefreshCw size={14} className={list.status === 'loading' ? 'spin' : undefined} />} onClick={list.refresh} disabled={list.status === 'loading'} aria-label="Fetch the list again">
          Refresh
        </Button>
      </div>
      {help && (
        <div className="field-help">
          {list.status === 'error' && !list.models.length
            ? list.message
            : chosen
              ? [chosen.why, chosen.price].filter(Boolean).join(' · ')
              : value
                ? 'Not in the list now — check the name, or pick another.'
                : list.status === 'loading'
                  ? 'Fetching the list…'
                  : ''}
        </div>
      )}
    </div>
  );
}
