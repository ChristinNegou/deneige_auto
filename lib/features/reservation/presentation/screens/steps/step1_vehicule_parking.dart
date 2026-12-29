import 'package:cached_network_image/cached_network_image.dart';
import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../../../../core/config/app_config.dart';
import '../../../../../core/theme/app_theme.dart';
import '../../../../../l10n/app_localizations.dart';
import '../../bloc/new_reservation_bloc.dart';
import '../../bloc/new_reservation_event.dart';
import '../../bloc/new_reservation_state.dart';
import '../../../domain/entities/reservation.dart';
import '../../../domain/entities/vehicle.dart';
import '../../../../vehicule/presentation/widgets/vehicle_visuals.dart';

class Step1VehicleParkingScreen extends StatefulWidget {
  const Step1VehicleParkingScreen({super.key});

  @override
  State<Step1VehicleParkingScreen> createState() =>
      _Step1VehicleParkingScreenState();
}

class _Step1VehicleParkingScreenState extends State<Step1VehicleParkingScreen> {
  final TextEditingController _parkingSpotController = TextEditingController();
  final TextEditingController _customLocationController =
      TextEditingController();
  int _selectedLocationOption = 0; // 0 = none, 1 = parking spot, 2 = custom

  @override
  void initState() {
    super.initState();
    // Retour a cette etape ou reservation reprise : la saisie reste visible
    _syncFromState(context.read<NewReservationBloc>().state);
  }

  void _syncFromState(NewReservationState state) {
    final spot = state.parkingSpotNumber;
    final custom = state.customLocation;
    if (spot != null && spot.isNotEmpty) {
      _parkingSpotController.text = spot;
      _customLocationController.clear();
      _selectedLocationOption = 1;
    } else if (custom != null && custom.isNotEmpty) {
      _customLocationController.text = custom;
      _parkingSpotController.clear();
      _selectedLocationOption = 2;
    }
  }

  @override
  void dispose() {
    _parkingSpotController.dispose();
    _customLocationController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return BlocConsumer<NewReservationBloc, NewReservationState>(
      listenWhen: (prev, curr) => prev.reusedFromId != curr.reusedFromId,
      listener: (context, state) => setState(() => _syncFromState(state)),
      builder: (context, state) {
        final l10n = AppLocalizations.of(context)!;
        // Une fois une reservation reprise, la liste n'a plus d'utilite
        final showRecent =
            state.recentReservations.isNotEmpty && state.reusedFromId == null;
        return SingleChildScrollView(
          padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 16),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (showRecent) ...[
                _buildSectionHeader(l10n.reuse_title, Icons.replay_rounded),
                const SizedBox(height: 4),
                Text(
                  l10n.reuse_subtitle,
                  style: TextStyle(fontSize: 13, color: AppTheme.textSecondary),
                ),
                const SizedBox(height: 12),
                ...state.recentReservations.map((r) => Padding(
                      padding: const EdgeInsets.only(bottom: 8),
                      child: _RecentReservationCard(
                        reservation: r,
                        onTap: () => context
                            .read<NewReservationBloc>()
                            .add(ReuseReservation(r)),
                      ),
                    )),
                const SizedBox(height: 24),
              ],

              if (state.reuseVehicleMissing) ...[
                Container(
                  width: double.infinity,
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: AppTheme.surfaceContainer,
                    borderRadius: BorderRadius.circular(10),
                    border: Border.all(color: AppTheme.border),
                  ),
                  child: Text(
                    l10n.reuse_vehicleMissing,
                    style: TextStyle(fontSize: 13, color: AppTheme.textPrimary),
                  ),
                ),
                const SizedBox(height: 16),
              ],

              // Section Véhicule
              _buildSectionHeader(
                  l10n.step1_vehicle, Icons.directions_car_rounded),
              const SizedBox(height: 12),

              if (state.availableVehicles.isEmpty)
                _buildEmptyVehicles(context)
              else
                _buildVehicleList(context, state),

              const SizedBox(height: 32),

              // Section Emplacement
              _buildSectionHeader(
                  l10n.step1_location, Icons.location_on_rounded),
              const SizedBox(height: 12),

              _buildLocationOptions(context),

              const SizedBox(height: 24),
            ],
          ),
        );
      },
    );
  }

  Widget _buildSectionHeader(String title, IconData icon) {
    return Text(title, style: AppTheme.headlineSmall);
  }

  Widget _buildVehicleList(BuildContext context, NewReservationState state) {
    return Column(
      children: [
        ...state.availableVehicles.map((vehicle) {
          final isSelected = state.selectedVehicle?.id == vehicle.id;
          return Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: _VehicleCard(
              vehicle: vehicle,
              isSelected: isSelected,
              onTap: () => context
                  .read<NewReservationBloc>()
                  .add(SelectVehicle(vehicle)),
            ),
          );
        }),
        const SizedBox(height: 8),
        _buildAddVehicleButton(context),
      ],
    );
  }

  Widget _buildAddVehicleButton(BuildContext context) {
    return TextButton.icon(
      onPressed: () => _navigateToAddVehicle(context),
      icon: const Icon(Icons.add, size: 18),
      label: Text(AppLocalizations.of(context)!.step1_addVehicle),
      style: TextButton.styleFrom(
        foregroundColor: AppTheme.textPrimary,
        padding: const EdgeInsets.symmetric(vertical: 12),
      ),
    );
  }

  Widget _buildLocationOptions(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Column(
      children: [
        // Option 1: Place assignée
        _buildLocationOption(
          title: l10n.step1_assignedSpot,
          subtitle: l10n.step1_haveSpotNumber,
          icon: Icons.local_parking_rounded,
          isSelected: _selectedLocationOption == 1,
          onTap: () {
            setState(() => _selectedLocationOption = 1);
            // Seule l'option visible compte : l'autre saisie est oubliee.
            context
                .read<NewReservationBloc>()
                .add(UpdateParkingSpotNumber(_parkingSpotController.text));
          },
          child: _selectedLocationOption == 1
              ? Padding(
                  padding: const EdgeInsets.only(top: 12),
                  child: TextField(
                    controller: _parkingSpotController,
                    // Meme limite que le serveur
                    maxLength: 20,
                    decoration: InputDecoration(
                      counterText: '',
                      hintText:
                          AppLocalizations.of(context)!.step1_spotNumberHint,
                      hintStyle: TextStyle(color: AppTheme.textTertiary),
                      filled: true,
                      fillColor: AppTheme.surfaceContainer,
                      border: OutlineInputBorder(
                        borderRadius: BorderRadius.circular(10),
                        borderSide: BorderSide.none,
                      ),
                      contentPadding: const EdgeInsets.symmetric(
                          horizontal: 14, vertical: 12),
                    ),
                    textCapitalization: TextCapitalization.characters,
                    style: TextStyle(
                        fontWeight: FontWeight.w500,
                        letterSpacing: 1,
                        color: AppTheme.textPrimary),
                    onChanged: (value) {
                      _customLocationController.clear();
                      context
                          .read<NewReservationBloc>()
                          .add(UpdateParkingSpotNumber(value));
                    },
                  ),
                )
              : null,
        ),

        const SizedBox(height: 10),

        // Option 2: Emplacement libre
        _buildLocationOption(
          title: l10n.step1_freeLocation,
          subtitle: l10n.step1_describeLocation,
          icon: Icons.edit_location_alt_rounded,
          isSelected: _selectedLocationOption == 2,
          onTap: () {
            setState(() => _selectedLocationOption = 2);
            context
                .read<NewReservationBloc>()
                .add(UpdateCustomLocation(_customLocationController.text));
          },
          child: _selectedLocationOption == 2
              ? Padding(
                  padding: const EdgeInsets.only(top: 12),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      TextField(
                        controller: _customLocationController,
                        // Meme limite que le serveur
                        maxLength: 200,
                        decoration: InputDecoration(
                          counterText: '',
                          hintText: AppLocalizations.of(context)!
                              .step1_freeLocationHint,
                          hintStyle: TextStyle(color: AppTheme.textTertiary),
                          filled: true,
                          fillColor: AppTheme.surfaceContainer,
                          border: OutlineInputBorder(
                            borderRadius: BorderRadius.circular(10),
                            borderSide: BorderSide.none,
                          ),
                          contentPadding: const EdgeInsets.symmetric(
                              horizontal: 14, vertical: 12),
                        ),
                        maxLines: 2,
                        style: TextStyle(color: AppTheme.textPrimary),
                        onChanged: (value) {
                          _parkingSpotController.clear();
                          context
                              .read<NewReservationBloc>()
                              .add(UpdateCustomLocation(value));
                        },
                      ),
                      const SizedBox(height: 10),
                      Wrap(
                        spacing: 6,
                        runSpacing: 6,
                        children: [
                          _buildQuickChip(l10n.step1_chipFrontBuilding),
                          _buildQuickChip(l10n.step1_chipNearEntrance),
                          _buildQuickChip(l10n.step1_chipVisitorZone),
                          _buildQuickChip(l10n.step1_chipRearParking),
                        ],
                      ),
                    ],
                  ),
                )
              : null,
        ),
      ],
    );
  }

  Widget _buildLocationOption({
    required String title,
    required String subtitle,
    required IconData icon,
    required bool isSelected,
    required VoidCallback onTap,
    Widget? child,
  }) {
    return GestureDetector(
      onTap: onTap,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 200),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: isSelected
              ? AppTheme.primary.withValues(alpha: 0.05)
              : AppTheme.surface,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(
            color: isSelected ? AppTheme.textPrimary : AppTheme.border,
            width: isSelected ? 1.5 : 1,
          ),
        ),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              children: [
                Icon(icon,
                    size: 20,
                    color: isSelected
                        ? AppTheme.textPrimary
                        : AppTheme.textTertiary),
                const SizedBox(width: 10),
                Expanded(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        title,
                        style: TextStyle(
                          fontSize: 14,
                          fontWeight: FontWeight.w600,
                          color: isSelected
                              ? AppTheme.textPrimary
                              : AppTheme.textPrimary,
                        ),
                      ),
                      Text(
                        subtitle,
                        style: TextStyle(
                            fontSize: 12, color: AppTheme.textTertiary),
                      ),
                    ],
                  ),
                ),
                Container(
                  width: 20,
                  height: 20,
                  decoration: BoxDecoration(
                    shape: BoxShape.circle,
                    color:
                        isSelected ? AppTheme.textPrimary : Colors.transparent,
                    border: Border.all(
                      color:
                          isSelected ? AppTheme.textPrimary : AppTheme.border,
                      width: 1.5,
                    ),
                  ),
                  child: isSelected
                      ? Icon(Icons.check_rounded,
                          size: 13, color: AppTheme.onPrimary)
                      : null,
                ),
              ],
            ),
            if (child != null) child,
          ],
        ),
      ),
    );
  }

  Widget _buildQuickChip(String label) {
    return GestureDetector(
      onTap: () {
        setState(() {
          _customLocationController.text = label;
        });
        context.read<NewReservationBloc>().add(UpdateCustomLocation(label));
      },
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 6),
        decoration: BoxDecoration(
          color: AppTheme.surfaceContainer,
          borderRadius: BorderRadius.circular(16),
          border: Border.all(color: AppTheme.border),
        ),
        child: Text(
          label,
          style: TextStyle(fontSize: 12, color: AppTheme.textSecondary),
        ),
      ),
    );
  }

  Widget _buildEmptyVehicles(BuildContext context) {
    return Container(
      padding: const EdgeInsets.all(24),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(12),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        children: [
          Icon(Icons.directions_car_outlined,
              size: 48, color: AppTheme.textTertiary),
          const SizedBox(height: 12),
          Text(
            AppLocalizations.of(context)!.step1_noVehicle,
            style: TextStyle(
                fontSize: 15,
                fontWeight: FontWeight.w600,
                color: AppTheme.textPrimary),
          ),
          const SizedBox(height: 4),
          Text(
            AppLocalizations.of(context)!.step1_addFirstVehicle,
            style: TextStyle(fontSize: 13, color: AppTheme.textSecondary),
          ),
          const SizedBox(height: 16),
          ElevatedButton.icon(
            onPressed: () => _navigateToAddVehicle(context),
            icon: const Icon(Icons.add, size: 18),
            label: Text(AppLocalizations.of(context)!.common_add),
            style: ElevatedButton.styleFrom(
              backgroundColor: AppTheme.primary,
              foregroundColor: AppTheme.onPrimary,
              padding: const EdgeInsets.symmetric(horizontal: 20, vertical: 10),
              shape: RoundedRectangleBorder(
                  borderRadius: BorderRadius.circular(8)),
            ),
          ),
        ],
      ),
    );
  }

  Future<void> _navigateToAddVehicle(BuildContext context) async {
    final result = await Navigator.pushNamed(context, '/vehicles/add');
    if (result != null && result is bool && result == true && context.mounted) {
      context.read<NewReservationBloc>().add(LoadInitialData());
    }
  }
}

// Carte véhicule compacte
class _VehicleCard extends StatelessWidget {
  final Vehicle vehicle;
  final bool isSelected;
  final VoidCallback onTap;

  const _VehicleCard({
    required this.vehicle,
    required this.isSelected,
    required this.onTap,
  });

  @override
  Widget build(BuildContext context) {
    final hasPhoto = vehicle.photoUrl != null && vehicle.photoUrl!.isNotEmpty;
    final photoUrl =
        hasPhoto ? '${AppConfig.apiBaseUrl}${vehicle.photoUrl}' : null;

    return GestureDetector(
      onTap: onTap,
      child: AnimatedContainer(
        duration: const Duration(milliseconds: 200),
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(
          color: isSelected
              ? AppTheme.primary.withValues(alpha: 0.05)
              : AppTheme.surface,
          borderRadius: BorderRadius.circular(12),
          border: Border.all(
            color: isSelected ? AppTheme.textPrimary : AppTheme.border,
            width: isSelected ? 1.5 : 1,
          ),
        ),
        child: Row(
          children: [
            // Photo ou icône véhicule
            Container(
              width: 44,
              height: 44,
              decoration: BoxDecoration(
                color: AppTheme.surfaceContainer,
                borderRadius: BorderRadius.circular(8),
              ),
              clipBehavior: Clip.antiAlias,
              child: hasPhoto && photoUrl != null
                  ? CachedNetworkImage(
                      imageUrl: photoUrl,
                      fit: BoxFit.cover,
                      placeholder: (context, url) => Center(
                        child: SizedBox(
                          width: 20,
                          height: 20,
                          child: CircularProgressIndicator(
                            strokeWidth: 2,
                            color: AppTheme.primary,
                          ),
                        ),
                      ),
                      errorWidget: (context, url, error) => _buildIcon(),
                    )
                  : _buildIcon(),
            ),
            const SizedBox(width: 12),

            // Infos véhicule
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    vehicle.displayName,
                    style: TextStyle(
                      fontSize: 14,
                      fontWeight: FontWeight.w600,
                      color: AppTheme.textPrimary,
                    ),
                  ),
                  const SizedBox(height: 2),
                  Row(
                    children: [
                      VehicleColorDot(colorName: vehicle.color, size: 10),
                      const SizedBox(width: 6),
                      Text(
                        vehicle.color,
                        style: TextStyle(
                            fontSize: 12, color: AppTheme.textSecondary),
                      ),
                      if (vehicle.licensePlate != null) ...[
                        Text(' · ',
                            style: TextStyle(color: AppTheme.textTertiary)),
                        Text(
                          vehicle.licensePlate!,
                          style: TextStyle(
                              fontSize: 12, color: AppTheme.textSecondary),
                        ),
                      ],
                    ],
                  ),
                ],
              ),
            ),

            // Checkbox
            Container(
              width: 20,
              height: 20,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: isSelected ? AppTheme.textPrimary : Colors.transparent,
                border: Border.all(
                  color: isSelected ? AppTheme.textPrimary : AppTheme.border,
                  width: 1.5,
                ),
              ),
              child: isSelected
                  ? Icon(Icons.check_rounded,
                      size: 13, color: AppTheme.onPrimary)
                  : null,
            ),
          ],
        ),
      ),
    );
  }

  Widget _buildIcon() {
    return Center(
      child: Icon(
        vehicleTypeIcon(vehicle.type),
        size: 22,
        color: AppTheme.textSecondary,
      ),
    );
  }
}

/// Reservation passee proposee a la reprise : vehicule, adresse, emplacement.
class _RecentReservationCard extends StatelessWidget {
  final Reservation reservation;
  final VoidCallback onTap;

  const _RecentReservationCard({
    required this.reservation,
    required this.onTap,
  });

  String? get _place {
    final id = reservation.parkingSpot.id;
    if (id.startsWith('custom-') || id.startsWith('manual-')) {
      return id.substring(7);
    }
    final number = reservation.parkingSpot.spotNumber;
    return number == 'N/A' ? null : number;
  }

  @override
  Widget build(BuildContext context) {
    final place = _place;
    final details = [
      reservation.vehicle.displayName,
      if (place != null && place.isNotEmpty) place,
    ].join(' · ');
    return Material(
      color: AppTheme.surface,
      borderRadius: BorderRadius.circular(12),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(12),
        child: Container(
          padding: const EdgeInsets.all(14),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(12),
            border: Border.all(color: AppTheme.border),
          ),
          child: Row(
            children: [
              Icon(Icons.replay_rounded, size: 20, color: AppTheme.textPrimary),
              const SizedBox(width: 12),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Text(
                      reservation.locationAddress ?? '',
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style: TextStyle(
                        fontSize: 14,
                        fontWeight: FontWeight.w600,
                        color: AppTheme.textPrimary,
                      ),
                    ),
                    const SizedBox(height: 2),
                    Text(
                      details,
                      maxLines: 1,
                      overflow: TextOverflow.ellipsis,
                      style:
                          TextStyle(fontSize: 12, color: AppTheme.textTertiary),
                    ),
                  ],
                ),
              ),
              Icon(Icons.chevron_right_rounded, color: AppTheme.textTertiary),
            ],
          ),
        ),
      ),
    );
  }
}
