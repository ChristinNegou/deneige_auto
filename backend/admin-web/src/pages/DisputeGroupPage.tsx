import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Badge, Card, DataTable, ErrorState, Field, PageHeader, Spinner } from '../components/ui';
import type { Column } from '../components/ui';
import { api } from '../lib/api';
import { formatDateTime, formatMoney, formatRelative, fullName } from '../lib/format';
import { disputeStatus, disputeType, priority } from '../lib/labels';
import type { Dispute } from '../types';
import { BackLink } from './UserDetailPage';

const columns: Column<Dispute>[] = [
  {
    header: 'Litige',
    cell: (d) => (
      <div>
        <p className="font-bold">{disputeType[d.type] ?? d.type}</p>
        <p className="text-xs text-slate-2">Ouvert {formatRelative(d.createdAt)}</p>
      </div>
    ),
  },
  {
    header: 'Plaignant → défendeur',
    cell: (d) => (
      <span className="text-slate-2">
        {fullName(d.claimant?.user)} → {fullName(d.respondent?.user)}
      </span>
    ),
  },
  {
    header: 'Priorité',
    cell: (d) => {
      const p = priority(d.priority);
      return <Badge tone={p.tone}>{p.label}</Badge>;
    },
  },
  {
    header: 'Statut',
    cell: (d) => {
      const s = disputeStatus(d.status);
      return <Badge tone={s.tone}>{s.label}</Badge>;
    },
  },
];

/** Dossier d'une reservation : tous ses litiges, chacun avec sa decision. */
export function DisputeGroupPage() {
  const { reservationId = '' } = useParams();
  const navigate = useNavigate();
  const query = useQuery({
    queryKey: ['disputes', 'reservation', reservationId],
    queryFn: () => api<{ disputes: Dispute[] }>(`/disputes/admin/reservation/${reservationId}`),
  });

  if (query.isLoading) return <Spinner />;
  if (query.error || !query.data) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;

  const disputes = query.data.disputes;
  const r = disputes[0]?.reservation;
  const refunded = r?.refundAmount ?? 0;

  return (
    <>
      <PageHeader
        back={<BackLink to="/disputes" label="Litiges" />}
        title="Dossier de la réservation"
        subtitle={`${disputes.length} ${disputes.length > 1 ? 'litiges' : 'litige'} sur cette réservation`}
      />
      <div className="space-y-6">
        <Card title="Réservation">
          <dl className="divide-y divide-line/60">
            <Field label="Réservation">
              <Link className="text-glacier hover:underline" to={`/reservations/${reservationId}`}>
                {r?.departureTime ? formatDateTime(r.departureTime) : 'Voir la réservation'}
              </Link>
            </Field>
            <Field label="Payé">{formatMoney(r?.totalPrice)}</Field>
            {/* Le total rembourse est plafonne au montant paye, tous litiges confondus */}
            <Field label="Déjà remboursé">{formatMoney(refunded)}</Field>
          </dl>
        </Card>
        <Card title="Litiges" padded={false}>
          <DataTable columns={columns} rows={disputes} rowKey={(d) => d._id} onRowClick={(d) => navigate(`/disputes/${d._id}`)} />
        </Card>
      </div>
    </>
  );
}
