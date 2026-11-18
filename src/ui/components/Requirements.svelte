<script lang="ts">
  import type { Requirements } from '@/lib/model';

  let { req }: { req: Requirements } = $props();
</script>

<span class="reqs">
  {#if req.authContext}<span class="req" title={`Conditional Access authentication context ${req.authContext}`}>AC {req.authContext}</span>{/if}
  {#if req.mfa}<span class="req" title="Multifactor authentication required">MFA</span>{/if}
  {#if req.ticket}<span class="req" title="Ticket number required">Ticket</span>{/if}
  {#if req.approval}<span class="req warn" title="Activation needs approval">Approval</span>{/if}
  {#if req.source === 'default'}<span class="req muted" title="The policy could not be read yet. Requirements are learned from the first activation.">?</span>{/if}
</span>
