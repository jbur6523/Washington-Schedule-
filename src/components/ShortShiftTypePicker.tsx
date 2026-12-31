"use client";

import { useId } from "react";
import { Clock3, Moon, Sun } from "lucide-react";

const choices = [
  { type: "day_shift", label: "Day Shift", icon: Sun },
  { type: "night_shift", label: "Night Shift", icon: Moon }
] as const;

export type ShortShiftType = typeof choices[number]["type"];

export function ShortShiftTypePicker({ value, onChange, disabled }: {
  value: ShortShiftType | "";
  onChange: (type: ShortShiftType) => void;
  disabled?: boolean;
}) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="w-full text-xs font-extrabold uppercase tracking-wide text-slate-500">
        Shift type
        <span className="float-right font-bold normal-case tracking-normal text-rose-700">Required</span>
      </legend>
      <div className="mt-1.5 grid grid-cols-2 gap-2">
        {choices.map(({ type, label, icon: Icon }) => (
          <label key={type} className="relative">
            <input
              type="radio"
              name={name}
              value={type}
              required
              checked={value === type}
              onChange={() => onChange(type)}
              className="peer sr-only"
            />
            <span className="flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-2xl border border-slate-300 bg-white px-2 text-sm font-extrabold text-slate-700 transition-colors peer-checked:border-cyan-700 peer-checked:bg-cyan-700 peer-checked:text-white peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-cyan-700 peer-disabled:cursor-not-allowed peer-disabled:opacity-60">
              <Icon size={18} aria-hidden="true" />
              {label}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ShortShiftHours({ shift_start, shift_end }: { shift_start: string; shift_end: string }) {
  const compact = (time: string) => time.slice(0, 5).replace(":", "");
  return (
    <output aria-label="Shift hours" className="flex min-h-12 items-center justify-center gap-2 rounded-2xl bg-cyan-50 text-lg font-black tabular-nums text-cyan-800">
      <Clock3 size={18} aria-hidden="true" />
      {compact(shift_start)} - {compact(shift_end)}
    </output>
  );
}
