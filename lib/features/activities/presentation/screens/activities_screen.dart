import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:intl/intl.dart';
import '../../../../core/config/app_config.dart';
import '../../../../core/constants/app_routes.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../core/widgets/app_illustration.dart';
import '../../../../l10n/app_localizations.dart';
import '../../../reservation/domain/entities/reservation.dart';
import '../../../reservation/domain/entities/vehicle.dart';
import '../../../../core/widgets/grouped_list.dart';
import '../../../reservation/presentation/bloc/reservation_list_bloc.dart';
import '../../../reservation/domain/usecases/get_reservations_usecase.dart';
import '../../../reservation/domain/usecases/get_reservation_by_id_usecase.dart';
import '../../../reservation/domain/usecases/cancel_reservation_usecase.dart';
import '../../../../core/di/injection_container.dart';
import '../../../vehicule/presentation/widgets/vehicle_visuals.dart';
import 'package:deneige_auto/core/widgets/gradient_app_bar.dart';
import 'package:deneige_auto/core/widgets/illustration_scene.dart';

class ActivitiesScreen extends StatelessWidget {
  const ActivitiesScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return BlocProvider(
      create: (context) => ReservationListBloc(
        getReservations: sl<GetReservationsUseCase>(),
        getReservationById: sl<GetReservationByIdUseCase>(),
        cancelReservation: sl<CancelReservationUseCase>(),
      )..add(const LoadAllReservations()),
      child: const _ActivitiesScreenContent(),
    );
  }
}

class _ActivitiesScreenContent extends StatefulWidget {
  const _ActivitiesScreenContent();

  @override
  State<_ActivitiesScreenContent> createState() =>
      _ActivitiesScreenContentState();
}

class _ActivitiesScreenContentState extends State<_ActivitiesScreenContent>
    with SingleTickerProviderStateMixin {
  late TabController _tabController;

  /// Vehicule choisi dans les activites terminees (null = tous).
  String? _vehicleId;

  /// Periodes dont l'etat ouvert/ferme differe du defaut (seule la plus
  /// recente est ouverte par defaut).
  final Set<String> _toggled = {};

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 2, vsync: this);
  }

  @override
  void dispose() {
    _tabController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Scaffold(
      backgroundColor: AppTheme.background,
      appBar: GradientAppBar(
        title: l10n.activities_title,
        image: PromoImages.clipboard,
        colors: PromoGradients.night,
        bottom: TabBar(
          controller: _tabController,
          tabs: [
            Tab(text: l10n.activities_inProgress),
            Tab(text: l10n.activities_completed),
          ],
        ),
      ),
      body: BlocBuilder<ReservationListBloc, ReservationListState>(
        builder: (context, state) {
          if (state.isLoading) {
            return const Center(
              child: CircularProgressIndicator(),
            );
          }

          if (state.errorMessage != null) {
            return Center(
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Icon(
                    Icons.cloud_off_rounded,
                    size: 40,
                    color: AppTheme.textTertiary,
                  ),
                  const SizedBox(height: 16),
                  Text(
                    state.errorMessage!,
                    style: TextStyle(color: AppTheme.textSecondary),
                    textAlign: TextAlign.center,
                  ),
                  const SizedBox(height: 16),
                  OutlinedButton(
                    style: OutlinedButton.styleFrom(
                      minimumSize: const Size(160, 44),
                    ),
                    onPressed: () {
                      context
                          .read<ReservationListBloc>()
                          .add(const LoadAllReservations());
                    },
                    child: Text(l10n.common_retry),
                  ),
                ],
              ),
            );
          }

          // Filtrer les réservations en cours
          final inProgressReservations = state.reservations
              .where((r) =>
                  r.status == ReservationStatus.enRoute ||
                  r.status == ReservationStatus.inProgress ||
                  r.status == ReservationStatus.assigned)
              .toList();

          // Filtrer les réservations terminées
          final completedReservations = state.reservations
              .where((r) => r.status == ReservationStatus.completed)
              .toList();

          return TabBarView(
            controller: _tabController,
            children: [
              _buildActivityList(inProgressReservations, isCompleted: false),
              _buildCompletedList(completedReservations),
            ],
          );
        },
      ),
    );
  }

  Widget _buildActivityList(List<Reservation> reservations,
      {required bool isCompleted}) {
    if (reservations.isEmpty) {
      return Center(
        child: Column(
          mainAxisAlignment: MainAxisAlignment.center,
          children: [
            AppIllustration(
              type: IllustrationType.emptyActivities,
              width: 150,
              height: 150,
            ),
            const SizedBox(height: 20),
            Text(
              isCompleted
                  ? AppLocalizations.of(context)!.activities_emptyCompleted
                  : AppLocalizations.of(context)!.activities_emptyInProgress,
              style: AppTheme.headlineSmall,
            ),
            const SizedBox(height: 6),
            Text(
              isCompleted
                  ? AppLocalizations.of(context)!
                      .activities_emptyCompletedSubtitle
                  : AppLocalizations.of(context)!
                      .activities_emptyInProgressSubtitle,
              style: AppTheme.bodySmall,
              textAlign: TextAlign.center,
            ),
          ],
        ),
      );
    }

    return RefreshIndicator(
      onRefresh: () async {
        context.read<ReservationListBloc>().add(const LoadAllReservations());
      },
      child: ListView.builder(
        padding: const EdgeInsets.fromLTRB(20, 16, 20, 24),
        itemCount: reservations.length,
        itemBuilder: (context, index) {
          final reservation = reservations[index];
          return _buildActivityCard(reservation);
        },
      ),
    );
  }

  /// Terminees : filtre par vehicule (si plusieurs), puis rangees par
  /// periode, la plus recente ouverte et les autres repliees.
  Widget _buildCompletedList(List<Reservation> reservations) {
    if (reservations.isEmpty) {
      return _buildActivityList(reservations, isCompleted: true);
    }
    final l10n = AppLocalizations.of(context)!;

    final vehicles = <String, Vehicle>{};
    for (final r in reservations) {
      vehicles.putIfAbsent(r.vehicle.id, () => r.vehicle);
    }
    final vehicleId = vehicles.containsKey(_vehicleId) ? _vehicleId : null;
    final visible = vehicleId == null
        ? reservations
        : reservations.where((r) => r.vehicle.id == vehicleId).toList();
    final groups = groupByPeriod<Reservation>(
        context, visible, (r) => r.completedAt ?? r.departureTime);

    return RefreshIndicator(
      onRefresh: () async {
        context.read<ReservationListBloc>().add(const LoadAllReservations());
      },
      child: ListView(
        padding: const EdgeInsets.only(bottom: 24),
        children: [
          if (vehicles.length > 1)
            FilterChipsBar<String?>(
              options: [
                FilterOption<String?>(null, l10n.activities_allVehicles,
                    count: reservations.length),
                for (final v in vehicles.values)
                  FilterOption<String?>(
                    v.id,
                    v.licensePlate ?? '${v.make} ${v.model}',
                    icon: vehicleTypeIcon(v.type),
                    count:
                        reservations.where((r) => r.vehicle.id == v.id).length,
                  ),
              ],
              selected: vehicleId,
              onSelected: (id) => setState(() {
                _vehicleId = id;
                _toggled.clear();
              }),
            ),
          const SizedBox(height: 8),
          for (var i = 0; i < groups.length; i++)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 16),
              child: CollapsibleSection(
                key: ValueKey(groups[i].id),
                title: groups[i].label,
                count: groups[i].items.length,
                trailing: _formatTotal(groups[i].items),
                expanded: (i == 0) != _toggled.contains(groups[i].id),
                onToggle: () => setState(() {
                  if (!_toggled.remove(groups[i].id)) {
                    _toggled.add(groups[i].id);
                  }
                }),
                child: Column(
                  children: [
                    for (final r in groups[i].items) _buildActivityCard(r),
                  ],
                ),
              ),
            ),
        ],
      ),
    );
  }

  /// Total paye sur un groupe, au format de la langue.
  String _formatTotal(List<Reservation> items) {
    final locale = Localizations.localeOf(context).languageCode == 'en'
        ? 'en_CA'
        : 'fr_CA';
    final total = items.fold<double>(0, (sum, r) => sum + r.totalPrice);
    return NumberFormat.currency(locale: locale, symbol: '\$').format(total);
  }

  Widget _buildActivityCard(Reservation reservation) {
    final locale = Localizations.localeOf(context).languageCode == 'en'
        ? 'en_CA'
        : 'fr_CA';
    final when =
        DateFormat('d MMM, HH:mm', locale).format(reservation.departureTime);
    final statusColor = _getStatusColor(reservation.status);
    final isRated = reservation.status == ReservationStatus.completed &&
        reservation.rating != null;

    return Padding(
      padding: const EdgeInsets.only(bottom: 10),
      child: GlassCard(
        padding: const EdgeInsets.all(14),
        onTap: () {
          Navigator.pushNamed(
            context,
            AppRoutes.activityDetails,
            arguments: reservation.id,
          );
        },
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            // Statut et moment
            Row(
              children: [
                StatusBadge(
                  label: reservation.status.displayName,
                  color: statusColor,
                  small: true,
                ),
                const Spacer(),
                Text(when, style: AppTheme.bodySmall),
              ],
            ),
            const SizedBox(height: 12),

            // Vehicule
            Row(
              children: [
                Icon(
                  vehicleTypeIcon(reservation.vehicle.type),
                  size: 20,
                  color: AppTheme.textSecondary,
                ),
                const SizedBox(width: 10),
                Flexible(
                  child: Text(
                    '${reservation.vehicle.make} ${reservation.vehicle.model}',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: AppTheme.headlineSmall,
                  ),
                ),
                if (reservation.vehicle.licensePlate != null) ...[
                  const SizedBox(width: 10),
                  LicensePlate(plate: reservation.vehicle.licensePlate!),
                ],
              ],
            ),
            const Divider(height: 24),

            // Deneigeur, note et prix
            Row(
              children: [
                if (reservation.workerName != null) ...[
                  Icon(
                    Icons.person_outline_rounded,
                    size: 16,
                    color: AppTheme.textTertiary,
                  ),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(
                      reservation.workerName!,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: AppTheme.bodySmall,
                    ),
                  ),
                ],
                if (isRated) ...[
                  const SizedBox(width: 10),
                  Icon(Icons.star_rounded, size: 16, color: AppTheme.warning),
                  const SizedBox(width: 2),
                  Text(
                    reservation.rating!.toStringAsFixed(1),
                    style: AppTheme.labelMedium
                        .copyWith(color: AppTheme.textPrimary),
                  ),
                ],
                const Spacer(),
                Text(
                  '${reservation.totalPrice.toStringAsFixed(2)} \$',
                  style: TextStyle(
                    fontSize: 15,
                    fontWeight: FontWeight.w800,
                    color: AppTheme.textPrimary,
                    fontFeatures: [FontFeature.tabularFigures()],
                  ),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }

  Color _getStatusColor(ReservationStatus status) {
    switch (status) {
      case ReservationStatus.assigned:
        return AppTheme.statusAssigned;
      case ReservationStatus.enRoute:
        return AppTheme.statusEnRoute;
      case ReservationStatus.inProgress:
        return AppTheme.statusInProgress;
      case ReservationStatus.completed:
        return AppTheme.statusCompleted;
      default:
        return AppTheme.textSecondary;
    }
  }
}
