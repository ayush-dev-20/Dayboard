"use client";

import { Check, Copy } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createMcpToken, revokeMcpToken } from "@/actions/mcp-tokens";
import { updatePreferences } from "@/actions/settings";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { formatShortDate } from "@/lib/dates/relative";
import { SettingsRow } from "./settings-ui";

export type TokenRow = {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  expiresAt: string;
  status: "ACTIVE" | "EXPIRED" | "REVOKED";
};

type ScopeOption = { id: string; label: string; sensitive?: boolean; defaultOn: boolean };

const STATUS_TEXT = { ACTIVE: "Active", EXPIRED: "Expired", REVOKED: "Revoked" } as const;

/** "Allow other AI tools to use Dayboard" and the personal access tokens (V3 feature 09 §7A). Off by default. */
export function ConnectionsSettings({
  initialEnabled,
  tokens,
  scopes,
  endpoint,
}: {
  initialEnabled: boolean;
  tokens: TokenRow[];
  scopes: ScopeOption[];
  endpoint: string;
}) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(initialEnabled);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState(
    () => new Set(scopes.filter((s) => s.defaultOn).map((s) => s.id)),
  );
  const [secret, setSecret] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [pending, start] = useTransition();

  async function change(next: boolean) {
    setEnabled(next);
    const result = await updatePreferences({ mcpEnabled: next });
    if (!result.ok) {
      setEnabled(!next);
      toast.error(result.error.message);
      return;
    }
    if (!next) setSecret(null);
    router.refresh();
  }

  function create(event: React.FormEvent) {
    event.preventDefault();
    start(async () => {
      const result = await createMcpToken({ name, scopes: [...picked] });
      if (!result.ok) {
        toast.error(result.error.message);
        return;
      }
      setSecret(result.data.secret);
      setCopied(false);
      setName("");
      router.refresh();
    });
  }

  function revoke(id: string) {
    start(async () => {
      const result = await revokeMcpToken({ id });
      if (!result.ok) toast.error(result.error.message);
      else router.refresh();
    });
  }

  async function copy() {
    if (!secret) return;
    await navigator.clipboard.writeText(secret);
    setCopied(true);
  }

  return (
    <>
      <SettingsRow
        title="Allow other AI tools to use Dayboard"
        description="Lets tools like Claude Code or the Gemini CLI read what you allow and propose changes with a token you make here. They can never change anything on their own: every change waits for your approval in Dayboard. What they read is sent to the provider that tool uses, not to Dayboard’s. Off ends every token at once."
      >
        <Switch
          checked={enabled}
          onCheckedChange={change}
          aria-label="Allow other AI tools to use Dayboard"
        />
      </SettingsRow>

      {enabled ? (
        <>
          <section className="mt-6" aria-labelledby="tokens-heading">
            <h3 id="tokens-heading" className="type-label-caps text-muted-foreground">
              Tokens
            </h3>
            {tokens.length === 0 ? (
              <p className="mt-3 type-body-md text-muted-foreground">No tokens yet.</p>
            ) : (
              <ul className="mt-2" data-testid="mcp-tokens">
                {tokens.map((t) => (
                  <li
                    key={t.id}
                    className="flex items-center justify-between gap-4 border-b border-border py-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate type-body-md font-semibold text-foreground">
                        {t.name}{" "}
                        <span className="font-mono font-normal text-muted-foreground">
                          {t.prefix}…
                        </span>
                      </p>
                      <p className="type-body-sm text-muted-foreground">
                        {STATUS_TEXT[t.status]} ·{" "}
                        {t.lastUsedAt
                          ? `last used ${formatShortDate(new Date(t.lastUsedAt))}`
                          : "never used"}{" "}
                        · expires {formatShortDate(new Date(t.expiresAt))}
                      </p>
                      <p className="type-body-sm text-muted-foreground">{t.scopes.join(", ")}</p>
                    </div>
                    {t.status === "ACTIVE" ? (
                      <Button
                        variant="secondary"

                        disabled={pending}
                        onClick={() => revoke(t.id)}
                        aria-label={`Revoke ${t.name}`}
                      >
                        Revoke
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {secret ? (
            <div
              role="status"
              className="mt-4 rounded-md border border-border p-4"
              data-testid="mcp-secret"
            >
              <p className="type-body-md font-semibold text-foreground">
                Copy this token now. It won’t be shown again.
              </p>
              <div className="mt-2 flex items-center gap-2">
                <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-sm">
                  {secret}
                </code>
                <Button variant="secondary" onClick={copy} aria-label="Copy token">
                  {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
            </div>
          ) : null}

          <form onSubmit={create} className="mt-6 space-y-3" aria-label="Make a token">
            <h3 className="type-label-caps text-muted-foreground">Make a token</h3>
            <div className="space-y-1">
              <Label htmlFor="mcp-token-name">Name</Label>
              <Input
                id="mcp-token-name"
                value={name}
                maxLength={60}
                onChange={(e) => setName(e.target.value)}
                placeholder="Claude Code on my laptop"
                required
              />
            </div>
            <fieldset className="space-y-2">
              <legend className="type-body-md text-foreground">What it may do</legend>
              {scopes.map((s) => (
                <label key={s.id} className="flex items-start gap-2 type-body-md text-foreground">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={picked.has(s.id)}
                    onChange={(e) => {
                      const next = new Set(picked);
                      if (e.target.checked) next.add(s.id);
                      else next.delete(s.id);
                      setPicked(next);
                    }}
                  />
                  <span>
                    {s.label}
                    {s.sensitive ? (
                      <span className="text-muted-foreground">
                        {" "}
                        (personal; off unless you need it)
                      </span>
                    ) : null}
                  </span>
                </label>
              ))}
            </fieldset>
            <p className="type-body-sm text-muted-foreground">
              Expires in 90 days. You can make up to 5 tokens.
            </p>
            <Button type="submit" disabled={pending || !name.trim() || picked.size === 0}>
              Make token
            </Button>
          </form>

          <section className="mt-8" aria-labelledby="setup-heading">
            <h3 id="setup-heading" className="type-label-caps text-muted-foreground">
              Connect a tool
            </h3>
            <p className="mt-3 max-w-xl type-body-md text-foreground">
              Dayboard speaks MCP over HTTP at <code className="font-mono">{endpoint}</code>,
              sending the token as <code className="font-mono">Authorization: Bearer …</code>. These
              lines follow each tool’s documented setup but haven’t been tried against the real
              tools yet.
            </p>
            <pre className="mt-3 overflow-x-auto rounded-md bg-muted p-3 font-mono text-sm">
              {`claude mcp add --transport http dayboard ${endpoint} \\\n  --header "Authorization: Bearer <your token>"`}
            </pre>
            <p className="mt-3 type-body-md text-foreground">
              Gemini CLI: add a server under <code className="font-mono">mcpServers</code> in{" "}
              <code className="font-mono">settings.json</code> with{" "}
              <code className="font-mono">httpUrl</code> and the same header.
            </p>
          </section>
        </>
      ) : null}
    </>
  );
}
