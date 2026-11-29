import { useEffect, useState } from 'react';
import { Alert, Autocomplete, Button, Checkbox, Code, Group, Modal, Stack, Text } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { setTargetRevision, useRevisionSuggestions, type AppSummary, type ClusterState } from '../api';
import { trackedRev } from '../format';

interface Props {
  app: string;
  /** Clusters in config order; only those with the app are offered. */
  clusters: ClusterState[];
  cells: Record<string, AppSummary>;
  cluster?: string;
  opened: boolean;
  onClose: () => void;
  /** Called with the clusters that were changed, to compare them with the new revision. */
  onChanged: (clusters: string[]) => void;
}

/** Changes the revision an app tracks on a single cluster or on the selected clusters. */
export function TargetRevisionDialog({ app, clusters, cells, cluster, opened, onClose, onChanged }: Props) {
  const queryClient = useQueryClient();
  const present = clusters.filter((c) => cells[c.key] && (!cluster || c.key === cluster));
  const editable = present.filter((c) => !cells[c.key].multiSource);
  const [revision, setRevision] = useState('');
  const [suggestionsOpen, setSuggestionsOpen] = useState(false);
  const [included, setIncluded] = useState<ReadonlySet<string>>(new Set());
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!opened) {
      setSuggestionsOpen(false);
      return;
    }
    const current = new Set(editable.map((c) => trackedRev(cells[c.key])));
    // Start from the current revision when all clusters agree, so a small edit is easy.
    setRevision(current.size === 1 ? [...current][0] : '');
    setIncluded(new Set(editable.map((c) => c.key)));
    setErrors({});
    // Only on open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened, cluster]);

  const rev = revision.trim();
  const invalid = /\s/.test(rev) ? 'A revision cannot contain spaces.' : undefined;
  const selected = editable.filter((c) => cluster || included.has(c.key));
  // Clusters that already track this revision are left alone.
  const chosen = selected.filter((c) => trackedRev(cells[c.key]) !== rev);
  const autoSynced = chosen.filter((c) => cells[c.key].autoSync);
  const suggestions = useRevisionSuggestions(app, opened ? selected : [], cells);
  const sharedWith = suggestions.slice(1).map(({ data }) => new Set(data));
  const options = suggestions[0]?.data?.filter((ref) => sharedWith.every((refs) => refs.has(ref))) ?? [];
  const loadingSuggestions = suggestions.some((query) => query.isFetching && query.data === undefined);
  const failedSuggestions = selected.filter((_, i) => suggestions[i]?.isError && suggestions[i].data === undefined);

  const toggle = (key: string) =>
    setIncluded((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  const apply = async () => {
    setSuggestionsOpen(false);
    setSubmitting(true);
    setErrors({});
    const results = await Promise.allSettled(chosen.map((c) => setTargetRevision(app, c.key, rev)));
    const failed: Record<string, string> = {};
    const changed: string[] = [];
    results.forEach((res, i) => {
      if (res.status === 'rejected') failed[chosen[i].key] = (res.reason as Error).message;
      else changed.push(chosen[i].key);
    });
    queryClient.invalidateQueries({ queryKey: ['apps', app] });
    queryClient.invalidateQueries({ queryKey: ['audit', app] });
    if (changed.length > 0) onChanged(changed);
    setSubmitting(false);
    setErrors(failed);
    if (Object.keys(failed).length === 0) onClose();
  };

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      closeOnClickOutside={!submitting}
      closeOnEscape={!submitting}
      withCloseButton={!submitting}
      size="lg"
      yOffset="3dvh"
      title={
        <Text fw={700}>
          Change the revision {app} tracks{cluster && ` on ${present[0]?.displayName ?? cluster}`}
        </Text>
      }
    >
      <Stack gap="md">
        <Text size="sm" c="dimmed">
          ArgoCD compares the app with the new revision. Use <Code>HEAD</Code> for the default Git branch.
        </Text>

        <Stack gap={4}>
          <Autocomplete
            label="Target revision"
            description="Search for a branch, tag or chart version, or enter a revision manually."
            value={revision}
            onChange={setRevision}
            onFocus={(event) => event.currentTarget.select()}
            // Keep the form in place when focus moves to another control.
            dropdownOpened={suggestionsOpen}
            onDropdownOpen={() => setSuggestionsOpen(true)}
            onOptionSubmit={() => setSuggestionsOpen(false)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setSuggestionsOpen(false);
            }}
            data={options}
            limit={50}
            maxDropdownHeight="min(14rem, 25dvh)"
            clearable
            error={invalid}
            disabled={submitting}
            data-autofocus
            comboboxProps={{ withinPortal: false, hideDetached: false }}
            styles={{
              input: { fontFamily: 'var(--mantine-font-family-monospace)' },
              // Let the dialog grow around the suggestions so they do not cover the form.
              dropdown: { position: 'static', marginTop: 'var(--mantine-spacing-xs)' },
            }}
          />
          {loadingSuggestions && (
            <Text role="status" size="xs" c="dimmed">Loading revision suggestions…</Text>
          )}
          {failedSuggestions.length > 0 && (
            <Text role="status" size="xs" c="dimmed">
              Could not load suggestions for {failedSuggestions.map((c) => c.displayName).join(', ')}.
              You can enter a revision manually.
            </Text>
          )}
          {opened && !loadingSuggestions && failedSuggestions.length === 0 && selected.length > 1 && options.length === 0 && (
            <Text role="status" size="xs" c="dimmed">The selected clusters have no shared revision suggestions.</Text>
          )}
        </Stack>

        {!cluster && (
          <Stack gap={6}>
            {present.map((c) => {
              const s = cells[c.key];
              return (
                <Checkbox
                  key={c.key}
                  checked={!s.multiSource && included.has(c.key)}
                  disabled={s.multiSource || submitting}
                  onChange={() => toggle(c.key)}
                  label={
                    <Group gap={8}>
                      <Text size="sm" span>
                        {c.displayName}
                      </Text>
                      <Text size="xs" c="dimmed" span>
                        {s.multiSource ? (
                          'several sources. Change the revision in ArgoCD.'
                        ) : (
                          <>
                            tracks <Code>{trackedRev(s)}</Code>
                            {s.autoSync && ' · auto-sync'}
                          </>
                        )}
                      </Text>
                    </Group>
                  }
                  error={errors[c.key]}
                />
              );
            })}
          </Stack>
        )}

        {autoSynced.length > 0 && (
          <Alert color="yellow" variant="light">
            ArgoCD will automatically deploy the new revision on {autoSynced.map((c) => c.displayName).join(', ')}.
          </Alert>
        )}
        {Object.keys(errors).length > 0 && (
          <Alert color="red" variant="light" title="Revision change failed">
            {cluster ? errors[cluster] : 'See the error next to each affected cluster.'}
          </Alert>
        )}

        <Group justify="flex-end" gap="sm">
          <Button variant="default" disabled={submitting} onClick={onClose}>
            Cancel
          </Button>
          <Button loading={submitting} disabled={!rev || !!invalid || chosen.length === 0} onClick={apply}>
            {cluster ? 'Change revision' : chosen.length === 1 ? 'Change on 1 cluster' : `Change on ${chosen.length} clusters`}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
