import { useNavigate } from 'react-router-dom';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Gavel } from 'lucide-react';
import { Badge, Card, DataTable, EmptyState, ErrorState, PageHeader, Pager, Select, Spinner } from '../components/ui';
import type { Column } from '../components/ui';
import { api } from '../lib/api';
import { formatDateTime, formatMoney, formatRelative, fullName } from '../lib/format';
import { disputeStatus, disputeType, priority } from '../lib/labels';
import { useListParams } from '../lib/useListParams';
import type { DisputeGroup, Pagination } from '../types';

/** Types distincts d'un dossier, dans l'ordre d'ouverture. */
const typesOf = (g: DisputeGroup) => [...new Set(g.disputes.map((d) => disputeType[d.type] ?? d.type))];

const columns: Column<DisputeGroup>[] = [
  {
    header: 'Réservation',
    cell: (g) => (
      <div>
        <p className="font-bold">{g.reservation.address ?? 'Adresse inconnue'}</p>
        <p className="text-xs text-slate-2">
          {fullName(g.reservation.client)} · {fullName(g.reservation.worker)}
          {g.reservation.departureTime ? ` · ${formatDateTime(g.reservation.departureTime)}` : ''}
        </p>
      </div>
    ),
  },
  {
    header: 'Litiges',
    cell: (g) => (
      <div>
        <p className="font-bold">
          {g.count} {g.count > 1 ? 'litiges' : 'litige'}
          {g.openCount > 0 && g.openCount < g.count && <span className="font-normal text-slate-2"> · {g.openCount} en cours</span>}
        </p>
        <p className="text-xs text-slate-2">{typesOf(g).join(', ')}</p>
      </div>
    ),
  },
  {
    header: 'Priorité',
    cell: (g) => {
      const p = priority(g.priority);
      return <Badge tone={p.tone}>{p.label}</Badge>;
    },
  },
  {
    header: 'Statut',
    cell: (g) => {
      const s = disputeStatus(g.status);
      return (
        <div>
          <Badge tone={s.tone}>{s.label}</Badge>
          {g.nextDeadline && <p className="mt-1 text-xs text-slate-2">Échéance {formatRelative(g.nextDeadline)}</p>}
        </div>
      );
    },
  },
  { header: 'Payé', align: 'right', cell: (g) => <span className="tabular font-extrabold">{formatMoney(g.reservation.totalPrice)}</span> },
];

export function DisputesPage() {
  const navigate = useNavigate();
  const { values, page, set } = useListParams(['status', 'type', 'priority'] as const);

  const query = useQuery({
    queryKey: ['disputes', 'groups', values, page],
    queryFn: () =>
      api<{ groups: DisputeGroup[]; pagination: Pagination }>('/disputes/admin/by-reservation', {
        query: { page, limit: 20, ...values },
      }),
    placeholderData: keepPreviousData,
  });

  // Un seul litige : on l'ouvre directement ; sinon le dossier de la reservation
  const open = (g: DisputeGroup) =>
    navigate(g.count === 1 ? `/disputes/${g.disputes[0]._id}` : `/disputes/reservation/${g.reservation._id}`);

  return (
    <>
      <PageHeader title="Litiges" subtitle="Une ligne par réservation : tous ses litiges et signalements réunis, les plus urgents en premier." />
      <Card padded={false}>
        <div className="flex flex-wrap gap-3 border-b border-line/70 px-5 py-3">
          <Select value={values.status} onChange={(e) => set('status', e.target.value)} aria-label="Statut" className="w-48">
            <option value="">Tous les statuts</option>
            <option value="open">Ouverts</option>
            <option value="under_review">En examen</option>
            <option value="pending_response">Attente réponse</option>
            <option value="appealed">En appel</option>
            <option value="escalated">Escaladés</option>
            <option value="resolved">Résolus</option>
            <option value="closed">Fermés</option>
          </Select>
          <Select value={values.type} onChange={(e) => set('type', e.target.value)} aria-label="Type" className="w-48">
            <option value="">Tous les types</option>
            {Object.entries(disputeType).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
          <Select value={values.priority} onChange={(e) => set('priority', e.target.value)} aria-label="Priorité" className="w-40">
            <option value="">Toutes priorités</option>
            <option value="urgent">Urgente</option>
            <option value="high">Haute</option>
            <option value="medium">Moyenne</option>
            <option value="low">Basse</option>
          </Select>
        </div>
        {query.isLoading ? (
          <Spinner />
        ) : query.error ? (
          <ErrorState error={query.error} onRetry={() => query.refetch()} />
        ) : query.data?.groups.length ? (
          <>
            <DataTable columns={columns} rows={query.data.groups} rowKey={(g) => g.reservation._id} onRowClick={open} />
            <Pager page={page} pages={query.data.pagination.pages ?? 1} total={query.data.pagination.total} onPage={(p) => set('page', p)} />
          </>
        ) : (
          <EmptyState icon={<Gavel className="h-5 w-5" />} title="Aucun litige" hint="Aucun litige ne correspond à ces filtres." />
        )}
      </Card>
    </>
  );
}
