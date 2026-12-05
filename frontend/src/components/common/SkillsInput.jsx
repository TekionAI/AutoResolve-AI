import React, { useId, useState } from 'react';
import { X } from 'lucide-react';

// Chip-style skills editor. Suggestions come from the dealership's bay
// services, part categories and operation names, i.e. the exact words the
// scheduler matches technicians on.
export default function SkillsInput({ value = [], onChange, suggestions = [] }) {
  const [text, setText] = useState('');
  const listId = useId();

  const has = (skill) =>
    value.some((s) => s.toLowerCase() === skill.toLowerCase());

  const add = (raw) => {
    const typed = raw.trim().replace(/\s+/g, ' ');
    if (!typed) return;
    // Use the suggestion's exact wording when it matches ignoring case.
    const skill =
      suggestions.find((s) => s.toLowerCase() === typed.toLowerCase()) || typed;
    if (!has(skill)) onChange([...value, skill]);
    setText('');
  };

  const remove = (skill) => onChange(value.filter((s) => s !== skill));

  const handleKeyDown = (event) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      add(text);
    } else if (event.key === 'Backspace' && !text && value.length) {
      remove(value[value.length - 1]);
    }
  };

  const handleChange = (event) => {
    const next = event.target.value;
    // Picking from the dropdown (not typing) adds the suggestion at once.
    // Typing "Engine" on the way to "Engine Oil" must not auto-add "Engine".
    const inputType = event.nativeEvent?.inputType;
    const pickedFromList = !inputType || inputType === 'insertReplacementText';
    if (pickedFromList && suggestions.some((s) => s === next)) {
      add(next);
      return;
    }
    if (next.includes(',')) {
      next.split(',').slice(0, -1).forEach(add);
      setText(next.split(',').pop());
      return;
    }
    setText(next);
  };

  const unused = suggestions.filter((s) => !has(s));

  return (
    <div>
      <div className="rounded-lg border border-rule-2 bg-paper flex min-h-[44px] flex-wrap items-center gap-2 px-2 py-1.5 focus-within:border-brand-500">
        {value.map((skill) => (
          <span
            key={skill}
            className="flex items-center gap-1 rounded-md bg-brand-500/10 px-2 py-1 text-xs font-medium text-brand-300"
          >
            {skill}
            <button
              type="button"
              onClick={() => remove(skill)}
              className="text-brand-300/70 hover:text-ink"
              aria-label={`Remove ${skill}`}
            >
              <X size={12} />
            </button>
          </span>
        ))}
        <input
          list={listId}
          value={text}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onBlur={() => add(text)}
          placeholder={value.length ? 'Add another…' : 'e.g. Brake Service, Engine'}
          className="min-w-[140px] flex-1 bg-transparent px-1 py-1 text-sm text-ink outline-none placeholder:text-muted"
        />
        <datalist id={listId}>
          {unused.map((s) => (
            <option key={s} value={s} />
          ))}
        </datalist>
      </div>

      {unused.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {unused.slice(0, 12).map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => add(s)}
              className="rounded-md border border-dark-700 px-2 py-0.5 text-xs text-muted hover:border-brand-500/50 hover:text-brand-300"
            >
              + {s}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
