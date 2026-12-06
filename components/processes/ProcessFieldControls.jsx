"use client";

import { useState } from "react";
import { IconX } from "@tabler/icons-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useUiText } from "@/components/i18n/use-ui-text";

export const emptySchema = {
  type: "object",
  properties: {},
  additionalProperties: false,
};
export const optionsOf = (items = []) =>
  items.map((item) =>
    typeof item === "string"
      ? { value: item, label: item }
      : { value: item.id, label: item.display_name || item.name || item.id },
  );
export function setting(value, fallback) {
  if (value == null || value === "") return fallback;
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

export function Choice({
  id,
  label,
  value = "",
  options = [],
  onValueChange,
  placeholder,
  clearable = true,
  disabled = false,
}) {
  const tUi = useUiText();
  const choices = [...options];
  if (value && !choices.some((o) => o.value === value))
    choices.push({ value, label: value });
  if (clearable)
    choices.unshift({ value: "", label: placeholder || tUi("None") });
  return (
    <SearchableSelect
      id={id}
      aria-label={label}
      value={value}
      onChange={onValueChange}
      disabled={disabled}
      placeholder={placeholder || tUi("Select…")}
      options={choices}
      searchPlaceholder={tUi("Type to filter…")}
      emptyText={tUi("No results")}
    />
  );
}

export function MultiChoice({ id, value = [], options, onChange, label }) {
  const tUi = useUiText();
  return (
    <div className="space-y-2">
      {value.map((v) => (
        <div
          key={v}
          className="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-sm"
        >
          {options.find((o) => o.value === v)?.label || v}
          <Remove
            name={options.find((o) => o.value === v)?.label || v}
            onClick={() => onChange(value.filter((s) => s !== v))}
          />
        </div>
      ))}
      <Choice
        id={id}
        label={label}
        options={options.filter((o) => !value.includes(o.value))}
        clearable={false}
        placeholder={tUi("Add option")}
        onValueChange={(v) => onChange([...value, v])}
      />
    </div>
  );
}

function Remove({ name, onClick }) {
  const tUi = useUiText();
  return (
    <Button
      type="button"
      size="icon"
      variant="ghost"
      className="size-8 shrink-0"
      aria-label={tUi("Remove") + " " + name}
      onClick={onClick}
    >
      <IconX className="size-4" />
    </Button>
  );
}

// Partner payloads and downstream steps can introduce paths absent from the current graph.
export function PathChoice({
  id,
  label,
  options = [],
  value = "",
  onValueChange,
  onCommit,
  placeholder,
}) {
  const tUi = useUiText();
  const [editing, setEditing] = useState(false);
  const known = options.includes(value);
  const custom = editing || (!!value && !known);
  const customKey = "::custom::";
  return (
    <div className="space-y-1">
      {options.length > 0 && (
        <Choice
          id={id}
          label={label}
          value={custom ? customKey : value}
          options={[
            ...optionsOf(options),
            { value: customKey, label: tUi("Custom value") },
          ]}
          placeholder={placeholder}
          onValueChange={(v) => {
            setEditing(v === customKey);
            if (v !== customKey) {
              onValueChange(v);
              onCommit?.(v);
            }
          }}
        />
      )}
      {(!options.length || custom) && (
        <Input
          id={options.length ? undefined : id}
          aria-label={label}
          placeholder={placeholder}
          value={value}
          onChange={(e) => onValueChange(e.target.value)}
          onBlur={(e) => onCommit?.(e.target.value)}
        />
      )}
    </div>
  );
}

function Rename({ value, options, commit, exists, label }) {
  const [draft, setDraft] = useState(value);
  const apply = (v) => {
    const next = v.trim();
    if (next && next !== value && !exists(next)) commit(next);
    else setDraft(value);
  };
  return (
    <PathChoice
      label={label}
      value={draft}
      options={options}
      onValueChange={setDraft}
      onCommit={apply}
    />
  );
}

export function MappingFields({
  value,
  onChange,
  sources = [],
  destinations = [],
  skills,
  id,
}) {
  const tUi = useUiText();
  const [key, setKey] = useState(""),
    [source, setSource] = useState("");
  const keyLabel = skills ? tUi("Skill") : tUi("Destination field");
  const sourceLabel = skills ? tUi("Proficiency") : tUi("Source field");
  const levels = Array.from({ length: 10 }, (_, i) => ({
    value: String(i + 1),
    label: String(i + 1),
  }));
  const has = (name) => Object.hasOwn(value, name);
  function changeKey(old, next) {
    onChange(
      Object.fromEntries(
        Object.entries(value).map(([k, v]) => [k === old ? next : k, v]),
      ),
    );
  }
  function sourceField(v, change) {
    return skills ? (
      <Choice
        label={sourceLabel}
        clearable={false}
        options={levels}
        value={String(v || 1)}
        onValueChange={(n) => change(Number(n))}
      />
    ) : (
      <PathChoice
        label={sourceLabel}
        placeholder={sourceLabel}
        options={sources}
        value={v}
        onValueChange={change}
      />
    );
  }
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-[1fr_1fr_2rem] gap-2 text-xs text-muted-foreground">
        <span>{keyLabel}</span>
        <span>{sourceLabel}</span>
      </div>
      {Object.entries(value).map(([dest, src]) => (
        <div
          key={dest}
          className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_2rem] items-center gap-2"
        >
          {skills ? (
            <Choice
              label={keyLabel}
              value={dest}
              clearable={false}
              options={skills.filter((o) => o.value === dest || !has(o.value))}
              onValueChange={(next) => changeKey(dest, next)}
            />
          ) : (
            <Rename
              label={keyLabel}
              value={dest}
              options={destinations}
              exists={has}
              commit={(next) => changeKey(dest, next)}
            />
          )}
          {sourceField(src, (v) => onChange({ ...value, [dest]: v }))}
          <Remove
            name={dest}
            onClick={() =>
              onChange(
                Object.fromEntries(
                  Object.entries(value).filter(([k]) => k !== dest),
                ),
              )
            }
          />
        </div>
      ))}
      <div className="grid grid-cols-2 gap-2">
        {skills ? (
          <Choice
            id={id}
            label={keyLabel}
            value={key}
            clearable={false}
            options={skills.filter((o) => !has(o.value))}
            onValueChange={setKey}
          />
        ) : (
          <PathChoice
            id={id}
            label={keyLabel}
            placeholder={keyLabel}
            options={destinations.filter((d) => !has(d))}
            value={key}
            onValueChange={setKey}
          />
        )}
        {sourceField(source, setSource)}
      </div>
      <Button
        size="sm"
        type="button"
        variant="outline"
        disabled={
          !key.trim() || has(key.trim()) || (!skills && !String(source).trim())
        }
        onClick={() => {
          onChange({
            ...value,
            [key.trim()]: skills ? Number(source || 1) : source.trim(),
          });
          setKey("");
          setSource("");
        }}
      >
        {skills ? tUi("Add skill") : tUi("Add mapping")}
      </Button>
    </div>
  );
}

const types = [
  "string",
  "number",
  "integer",
  "boolean",
  "object",
  "array",
  "null",
];
function typedSchema(type) {
  if (type === "object") return { ...emptySchema };
  if (type === "array") return { type, items: { type: "string" } };
  return { type };
}

function TypeSelect({ value, onChange }) {
  const tUi = useUiText();
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-full" aria-label={tUi("Field type")}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {types.map((type) => (
          <SelectItem key={type} value={type}>
            {tUi(
              {
                string: "Text",
                number: "Number",
                integer: "Integer",
                boolean: "Boolean",
                object: "Object",
                array: "List",
                null: "Null",
              }[type],
            )}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function ComplexSchema({ value, onChange }) {
  const tUi = useUiText();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState(false);
  const source =
    typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return (
    <details
      className="text-sm"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer text-muted-foreground">
        {tUi("Advanced schema constraints")}
      </summary>
      {open && (
        <Textarea
          key={source}
          className="mt-2 font-mono text-xs"
          rows={6}
          defaultValue={source}
          aria-invalid={error}
          aria-label={tUi("Advanced JSON Schema")}
          onBlur={(e) => {
            if (e.target.value === source) return;
            try {
              const schema = JSON.parse(e.target.value);
              if (
                !schema ||
                typeof schema !== "object" ||
                Array.isArray(schema)
              )
                throw new Error();
              onChange(schema);
              setError(false);
            } catch {
              setError(true);
            }
          }}
        />
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {tUi("Enter a valid schema object.")}
        </p>
      )}
    </details>
  );
}
function ScalarRules({ schema, onChange }) {
  const tUi = useUiText();
  const [draft, setDraft] = useState("");
  const numeric = ["integer", "number"].includes(schema.type);
  const rules =
    schema.type === "string"
      ? [
          ["minLength", "Minimum length"],
          ["maxLength", "Maximum length"],
        ]
      : numeric
        ? [
            ["minimum", "Minimum"],
            ["maximum", "Maximum"],
          ]
        : [];
  const values = schema.enum || [];
  const candidate = numeric ? Number(draft) : draft;
  const valid =
    draft !== "" &&
    (!numeric || Number.isFinite(candidate)) &&
    (schema.type !== "integer" || Number.isInteger(candidate));
  function update(key, value) {
    const next = { ...schema };
    if (value === undefined) delete next[key];
    else next[key] = value;
    onChange(next);
  }
  return (
    <details className="space-y-2 text-sm">
      <summary className="cursor-pointer text-muted-foreground">
        {tUi("Field constraints")}
      </summary>
      {rules.map(([key, title]) => (
        <label key={key} className="block space-y-1">
          <span>{tUi(title)}</span>
          <Input
            type="number"
            step={schema.type === "number" ? "any" : 1}
            min={schema.type === "string" ? 0 : undefined}
            value={schema[key] ?? ""}
            onChange={(e) =>
              update(
                key,
                e.target.value === "" ? undefined : Number(e.target.value),
              )
            }
          />
        </label>
      ))}
      <Label>{tUi("Allowed values")}</Label>
      {values.map((v) => (
        <div
          key={String(v)}
          className="flex items-center justify-between rounded-md border ps-2"
        >
          {String(v)}
          <Remove
            name={String(v)}
            onClick={() =>
              update(
                "enum",
                values.length === 1
                  ? undefined
                  : values.filter((item) => item !== v),
              )
            }
          />
        </div>
      ))}
      <div className="flex gap-2">
        <Input
          aria-label={tUi("Allowed value")}
          type={numeric ? "number" : "text"}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={!valid || values.includes(candidate)}
          onClick={() => {
            update("enum", [...values, candidate]);
            setDraft("");
          }}
        >
          {tUi("Add value")}
        </Button>
      </div>
    </details>
  );
}
export function SchemaFields({ value, onChange, root = true }) {
  const tUi = useUiText();
  const schema = setting(value, emptySchema);
  const props = schema?.properties || {},
    required = schema?.required || [];
  const [name, setName] = useState("");
  if (!schema || typeof schema !== "object" || !types.includes(schema.type))
    return <ComplexSchema value={value} onChange={onChange} />;
  const setProperty = (key, def) =>
    onChange({ ...schema, properties: { ...props, [key]: def } });
  return (
    <div className="space-y-2">
      {!root && (
        <TypeSelect
          value={schema.type}
          onChange={(type) => onChange(typedSchema(type))}
        />
      )}
      {schema.type === "object" && (
        <>
          {Object.entries(props).map(([key, def]) => (
            <div key={key} className="space-y-2 rounded-md border p-2">
              <div className="flex items-center gap-1">
                <Rename
                  label={tUi("Field name")}
                  value={key}
                  exists={(k) => Object.hasOwn(props, k)}
                  commit={(next) =>
                    onChange({
                      ...schema,
                      properties: Object.fromEntries(
                        Object.entries(props).map(([k, v]) => [
                          k === key ? next : k,
                          v,
                        ]),
                      ),
                      required: required.map((k) => (k === key ? next : k)),
                    })
                  }
                />
                <Remove
                  name={key}
                  onClick={() =>
                    onChange({
                      ...schema,
                      properties: Object.fromEntries(
                        Object.entries(props).filter(([k]) => k !== key),
                      ),
                      required: required.filter((k) => k !== key),
                    })
                  }
                />
              </div>
              <SchemaFields
                value={def}
                onChange={(v) =>
                  setProperty(
                    key,
                    typeof v === "string" ? setting(v, def) || def : v,
                  )
                }
                root={false}
              />
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={required.includes(key)}
                  onCheckedChange={(v) =>
                    onChange({
                      ...schema,
                      required: v
                        ? [...required, key]
                        : required.filter((k) => k !== key),
                    })
                  }
                />
                {tUi("Required")}
              </label>
            </div>
          ))}
          <div className="flex gap-2">
            <Input
              aria-label={tUi("New field name")}
              placeholder={tUi("Field name")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={!name.trim() || Object.hasOwn(props, name.trim())}
              onClick={() => {
                setProperty(name.trim(), { type: "string" });
                setName("");
              }}
            >
              {tUi("Add field")}
            </Button>
          </div>
        </>
      )}
      {schema.type === "array" && (
        <div className="space-y-1 border-s ps-2">
          <Label>{tUi("List item type")}</Label>
          <SchemaFields
            value={schema.items || { type: "string" }}
            root={false}
            onChange={(items) => onChange({ ...schema, items })}
          />
        </div>
      )}
      {["string", "number", "integer"].includes(schema.type) && (
        <ScalarRules schema={schema} onChange={onChange} />
      )}
      {root && <ComplexSchema value={schema} onChange={onChange} />}
    </div>
  );
}
