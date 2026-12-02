import { cn } from '@/lib/utils'

/**
 * A switch (role="switch") for an on/off setting (Settings › Purposes, a rule's Enabled and Confirming): the label is
 * the element named by labelledBy, the state is read out as on or off. 44 px tall below lg. Inside a disabled fieldset
 * it is disabled too (it is a button).
 */
export function Switch({ checked, disabled, onChange, labelledBy, describedBy }: { checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; labelledBy: string; describedBy?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="group grid min-h-11 min-w-11 shrink-0 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-60 lg:min-h-8"
    >
      {/* The track's padding box is 38 x 22 px: the 18 px thumb sits at 2 px from the left when off and 18 px when on, so it
          stays inside the track. The off thumb has a border-control edge (3:1 against the track in both themes). */}
      <span aria-hidden data-switch-track className={cn('relative block h-6 w-10 rounded-full border transition-colors', checked ? 'border-primary bg-primary' : 'border-border-control bg-muted')}>
        <span
          data-switch-thumb
          className={cn(
            'absolute top-0.5 left-0 size-4.5 rounded-full shadow-card motion-safe:transition-transform',
            checked ? 'translate-x-4.5 bg-primary-foreground' : 'translate-x-0.5 border border-border-control bg-surface',
          )}
        />
      </span>
    </button>
  )
}
