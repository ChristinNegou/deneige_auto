import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:intl/intl.dart';
import '../../../../core/config/app_config.dart';
import '../../../../core/di/injection_container.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../l10n/app_localizations.dart';
import '../../domain/entities/parking_spot.dart';
import '../../domain/entities/reservation.dart';
import '../../domain/entities/vehicle.dart';
import '../widgets/address_autocomplete_field.dart';
import '../widgets/service_option_info.dart';
import '../bloc/edit_reservation_bloc.dart';
import 'package:deneige_auto/core/widgets/gradient_app_bar.dart';
import 'package:deneige_auto/core/widgets/illustration_scene.dart';

class EditReservationPage extends StatelessWidget {
  final Reservation reservation;

  const EditReservationPage({super.key, required this.reservation});

  @override
  Widget build(BuildContext context) {
    return BlocProvider(
      create: (context) =>
          sl<EditReservationBloc>()..add(LoadEditReservationData(reservation)),
      child: const EditReservationView(),
    );
  }
}

class EditReservationView extends StatefulWidget {
  const EditReservationView({super.key});

  @override
  State<EditReservationView> createState() => _EditReservationViewState();
}

class _EditReservationViewState extends State<EditReservationView> {
  final TextEditingController _addressController = TextEditingController();
  final FocusNode _addressFocus = FocusNode();
  bool _addressInitialized = false;
  final TextEditingController _spotController = TextEditingController();
  bool _spotInitialized = false;

  @override
  void dispose() {
    _spotController.dispose();
    _addressController.dispose();
    _addressFocus.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return BlocConsumer<EditReservationBloc, EditReservationState>(
      listener: (context, state) {
        if (state.isUpdateSuccessful) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(l10n.reservation_modifiedSuccess),
              backgroundColor: AppTheme.success,
              behavior: SnackBarBehavior.floating,
            ),
          );
          Navigator.pop(context, true); // Retour avec succès
        }

        if (state.errorMessage != null) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(state.errorMessage!),
              backgroundColor: AppTheme.error,
              behavior: SnackBarBehavior.floating,
            ),
          );
        }

        // Adresse actuelle affichee une seule fois, au chargement
        if (!_addressInitialized &&
            !state.isLoadingData &&
            state.locationAddress != null) {
          _addressInitialized = true;
          _addressController.text = state.locationAddress!;
        }

        // Emplacement actuel affiche une seule fois, au chargement
        if (!_spotInitialized &&
            !state.isLoadingData &&
            state.selectedParkingSpot != null) {
          _spotInitialized = true;
          final spot = state.selectedParkingSpot!.spotNumber;
          _spotController.text = spot == 'N/A' ? '' : spot;
        }
      },
      builder: (context, state) {
        if (state.isLoadingData) {
          return Scaffold(
            appBar: GradientAppBar(
              title: l10n.reservation_editTitle,
              image: PromoImages.pencil,
              colors: PromoGradients.night,
            ),
            body: const Center(child: CircularProgressIndicator()),
          );
        }

        // Vérifier si la réservation peut être éditée
        if (state.originalReservation != null &&
            !state.originalReservation!.canBeEdited) {
          return Scaffold(
            appBar: GradientAppBar(
              title: l10n.reservation_editTitle,
              image: PromoImages.pencil,
              colors: PromoGradients.night,
            ),
            body: Center(
              child: Padding(
                padding: const EdgeInsets.all(24.0),
                child: Column(
                  mainAxisAlignment: MainAxisAlignment.center,
                  children: [
                    Container(
                      width: 64,
                      height: 64,
                      decoration: BoxDecoration(
                        color: AppTheme.surfaceContainer,
                        shape: BoxShape.circle,
                      ),
                      child: Icon(
                        Icons.lock_clock_outlined,
                        size: 30,
                        color: AppTheme.textSecondary,
                      ),
                    ),
                    const SizedBox(height: 20),
                    Text(
                      l10n.reservation_editImpossible,
                      textAlign: TextAlign.center,
                      style: AppTheme.headlineMedium,
                    ),
                    const SizedBox(height: 8),
                    Text(
                      l10n.reservation_editImpossibleMessage,
                      textAlign: TextAlign.center,
                      style: AppTheme.bodyMedium
                          .copyWith(color: AppTheme.textSecondary),
                    ),
                    const SizedBox(height: 28),
                    OutlinedButton(
                      onPressed: () => Navigator.pop(context),
                      child: Text(l10n.common_back),
                    ),
                  ],
                ),
              ),
            ),
          );
        }

        return Scaffold(
          appBar: GradientAppBar(
            title: l10n.reservation_editTitle,
            image: PromoImages.pencil,
            colors: PromoGradients.night,
          ),
          body: ListView(
            padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
            children: [
              if (!state.hasChanges) ...[
                Container(
                  padding: const EdgeInsets.all(12),
                  decoration: BoxDecoration(
                    color: AppTheme.infoLight,
                    borderRadius: BorderRadius.circular(AppTheme.radiusMD),
                  ),
                  child: Row(
                    children: [
                      Icon(Icons.info_outline_rounded,
                          color: AppTheme.info, size: 20),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Text(
                          l10n.reservation_editSubtitle,
                          style:
                              AppTheme.bodySmall.copyWith(color: AppTheme.info),
                        ),
                      ),
                    ],
                  ),
                ),
                const SizedBox(height: 24),
              ],
              _buildVehicleSection(context, state),
              const SizedBox(height: 24),
              _buildParkingSpotSection(context, state),
              const SizedBox(height: 24),
              _buildLocationSection(context, state),
              const SizedBox(height: 24),
              _buildDepartureTimeSection(context, state),
              const SizedBox(height: 24),
              _buildServiceOptionsSection(context, state),
              const SizedBox(height: 24),
              _buildPriceCard(context, state),
            ],
          ),
          bottomNavigationBar: Container(
            padding: const EdgeInsets.fromLTRB(20, 12, 20, 12),
            decoration: BoxDecoration(
              color: AppTheme.surface,
              border: Border(top: BorderSide(color: AppTheme.divider)),
            ),
            child: SafeArea(
              top: false,
              child: _buildSubmitButton(context, state),
            ),
          ),
        );
      },
    );
  }

  /// Section de formulaire : un titre puis son contenu.
  Widget _buildSection(String title, Widget child) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(title, style: AppTheme.headlineSmall),
        const SizedBox(height: 10),
        child,
      ],
    );
  }

  Widget _buildVehicleSection(
      BuildContext context, EditReservationState state) {
    final l10n = AppLocalizations.of(context)!;
    return _buildSection(
      l10n.reservation_vehicle,
      DropdownButtonFormField<String>(
        initialValue: _getValidVehicleValue(state),
        decoration: InputDecoration(
          labelText: l10n.reservation_selectVehicle,
          helperText: l10n.edit_sameCategoryVehicles,
          helperMaxLines: 2,
          prefixIcon: const Icon(Icons.directions_car_filled_outlined),
        ),
        borderRadius: BorderRadius.circular(AppTheme.radiusMD),
        items: _buildVehicleItems(state),
        onChanged: (value) {
          if (value != null) {
            final vehicle = _getAllVehicles(state).firstWhere(
              (v) => v.id == value,
            );
            context.read<EditReservationBloc>().add(UpdateVehicle(vehicle));
          }
        },
      ),
    );
  }

  /// Emplacement : le numero de place, ou la description si la reservation
  /// a ete faite avec une description (meme format qu'a la creation).
  Widget _buildParkingSpotSection(
      BuildContext context, EditReservationState state) {
    final l10n = AppLocalizations.of(context)!;
    final isDescription =
        state.originalReservation?.parkingSpot.id.startsWith('custom-') ??
            false;
    return _buildSection(
      l10n.reservation_location,
      TextField(
        controller: _spotController,
        maxLength: isDescription ? 200 : 20,
        maxLines: isDescription ? 2 : 1,
        textCapitalization: isDescription
            ? TextCapitalization.sentences
            : TextCapitalization.characters,
        decoration: InputDecoration(
          labelText: isDescription
              ? l10n.step1_describeLocation
              : l10n.step1_haveSpotNumber,
          prefixIcon: const Icon(Icons.local_parking_rounded),
        ),
        onChanged: (value) {
          final text = value.trim();
          final now = DateTime.now();
          context.read<EditReservationBloc>().add(UpdateParkingSpot(
                ParkingSpot(
                  id: '${isDescription ? 'custom' : 'manual'}-$text',
                  spotNumber: text,
                  createdAt: now,
                  updatedAt: now,
                ),
              ));
        },
      ),
    );
  }

  /// Adresse : on cherche et on choisit une suggestion. Tant que le texte
  /// ne correspond pas a une suggestion choisie, l'enregistrement est bloque.
  Widget _buildLocationSection(
      BuildContext context, EditReservationState state) {
    final l10n = AppLocalizations.of(context)!;
    final bloc = context.read<EditReservationBloc>();
    final maxKm = AppConfig.maxEditDistanceKm.round();
    final tooFar = state.addressTooFar;
    return _buildSection(
      l10n.reservation_vehicleAddress,
      Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          AddressAutocompleteField(
            controller: _addressController,
            focusNode: _addressFocus,
            confirmedAddress:
                state.addressPending ? null : state.locationAddress,
            // Suggestions classees autour de l'adresse d'origine
            biasLatitude: state.originalReservation?.originLatitude ??
                state.locationLatitude,
            biasLongitude: state.originalReservation?.originLongitude ??
                state.locationLongitude,
            onEdited: () => bloc.add(AddressEdited()),
            onSelected: (s) => bloc.add(UpdateLocationAddress(
              address: s.fullAddress,
              latitude: s.latitude,
              longitude: s.longitude,
            )),
          ),
          const SizedBox(height: 6),
          Text(
            tooFar
                ? l10n.edit_addressTooFar(
                    state.distanceFromOriginKm!.round(), maxKm)
                : l10n.edit_addressLimit(maxKm),
            style: AppTheme.bodySmall.copyWith(
              color: tooFar ? AppTheme.error : AppTheme.textTertiary,
            ),
          ),
        ],
      ),
    );
  }

  Widget _buildDepartureTimeSection(
      BuildContext context, EditReservationState state) {
    final l10n = AppLocalizations.of(context)!;
    final dateFormat = DateFormat(
        'EEEE d MMMM, HH:mm',
        Localizations.localeOf(context).languageCode == 'en'
            ? 'en_CA'
            : 'fr_CA');

    return _buildSection(
      l10n.reservation_departureTime,
      Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          InkWell(
            onTap: () => _selectDateTime(context, state),
            borderRadius: BorderRadius.circular(AppTheme.radiusMD),
            child: InputDecorator(
              decoration: InputDecoration(
                labelText: l10n.reservation_selectDateTime,
                prefixIcon: const Icon(Icons.event_outlined),
                suffixIcon: const Icon(Icons.chevron_right_rounded),
              ),
              child: Text(
                state.departureTime != null
                    ? dateFormat.format(state.departureTime!)
                    : l10n.reservation_noDateSelected,
                style: AppTheme.bodyLarge,
              ),
            ),
          ),
          if (state.deadlineTime != null) ...[
            const SizedBox(height: 8),
            Text(
              AppLocalizations.of(context)!
                  .reservation_deadline(dateFormat.format(state.deadlineTime!)),
              style: AppTheme.bodySmall,
            ),
          ],
        ],
      ),
    );
  }

  Future<void> _selectDateTime(
      BuildContext context, EditReservationState state) async {
    final now = DateTime.now();
    final initialDate =
        state.departureTime ?? now.add(const Duration(hours: 2));

    final selectedDate = await showDatePicker(
      context: context,
      initialDate: initialDate,
      firstDate: now,
      lastDate: now.add(Duration(days: AppConfig.maxBookingDays)),
    );

    if (selectedDate != null && context.mounted) {
      final selectedTime = await showTimePicker(
        context: context,
        initialTime: TimeOfDay.fromDateTime(initialDate),
        builder: (context, child) => MediaQuery(
          data: MediaQuery.of(context).copyWith(alwaysUse24HourFormat: true),
          child: child!,
        ),
      );

      if (selectedTime != null && context.mounted) {
        final newDateTime = DateTime(
          selectedDate.year,
          selectedDate.month,
          selectedDate.day,
          selectedTime.hour,
          selectedTime.minute,
        );

        context
            .read<EditReservationBloc>()
            .add(UpdateDepartureTime(newDateTime));
      }
    }
  }

  /// Options payees : affichees en lecture seule. Elles font partie du prix
  /// paye, que le serveur ne laisse pas changer a la modification.
  Widget _buildServiceOptionsSection(
      BuildContext context, EditReservationState state) {
    final l10n = AppLocalizations.of(context)!;
    final options = state.originalReservation?.serviceOptions ?? const [];

    return _buildSection(
      l10n.reservation_serviceOptions,
      Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          GlassCard(
            padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 14),
            child: SizedBox(
              width: double.infinity,
              child: options.isEmpty
                  ? Text(l10n.step5_noOptions, style: AppTheme.labelLarge)
                  : Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        for (final option in options)
                          Padding(
                            padding: const EdgeInsets.symmetric(vertical: 4),
                            child: Row(
                              children: [
                                Icon(Icons.check_rounded,
                                    size: 18, color: AppTheme.textSecondary),
                                const SizedBox(width: 10),
                                Expanded(
                                  child: Text(
                                    serviceOptionInfo(l10n, option).title,
                                    style: AppTheme.labelLarge,
                                  ),
                                ),
                              ],
                            ),
                          ),
                      ],
                    ),
            ),
          ),
          const SizedBox(height: 8),
          Text(
            l10n.edit_optionsLocked,
            style: AppTheme.bodySmall.copyWith(color: AppTheme.textSecondary),
          ),
        ],
      ),
    );
  }

  /// Nouveau prix, avec l'ancien barre pour comparer.
  /// Le prix paye ne change pas a la modification ; si un choix le
  /// changerait, on explique comment proceder au lieu d'enregistrer.
  Widget _buildPriceCard(BuildContext context, EditReservationState state) {
    final l10n = AppLocalizations.of(context)!;
    final paid = state.originalReservation?.totalPrice ?? 0;

    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Container(
          width: double.infinity,
          padding: const EdgeInsets.all(20),
          decoration: BoxDecoration(
            color: AppTheme.primary,
            borderRadius: BorderRadius.circular(AppTheme.radiusXL),
          ),
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Text(
                l10n.edit_paidPrice,
                style: TextStyle(
                  fontSize: 13,
                  fontWeight: FontWeight.w600,
                  color: AppTheme.onPrimary.withValues(alpha: 0.7),
                ),
              ),
              const SizedBox(height: 4),
              Text(
                '${paid.toStringAsFixed(2)} \$',
                style: TextStyle(
                  fontSize: 30,
                  fontWeight: FontWeight.w800,
                  letterSpacing: -0.8,
                  color: AppTheme.onPrimary,
                  fontFeatures: [FontFeature.tabularFigures()],
                ),
              ),
            ],
          ),
        ),
        if (state.changesPrice) ...[
          const SizedBox(height: 12),
          Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Icon(Icons.info_outline_rounded,
                  size: 18, color: AppTheme.textPrimary),
              const SizedBox(width: 8),
              Expanded(
                child: Text(
                  l10n.edit_priceChangeNotAllowed,
                  style:
                      AppTheme.bodySmall.copyWith(color: AppTheme.textPrimary),
                ),
              ),
            ],
          ),
        ],
      ],
    );
  }

  Widget _buildSubmitButton(BuildContext context, EditReservationState state) {
    final l10n = AppLocalizations.of(context)!;
    final canSubmit =
        state.canSubmit && state.hasChanges && !state.changesPrice;

    return ElevatedButton(
      onPressed: canSubmit && !state.isLoading
          ? () {
              context
                  .read<EditReservationBloc>()
                  .add(SubmitReservationUpdate());
            }
          : null,
      child: state.isLoading
          ? SizedBox(
              width: 20,
              height: 20,
              child: CircularProgressIndicator(
                strokeWidth: 2,
                color: AppTheme.onPrimary,
              ),
            )
          : Text(
              !state.hasChanges
                  ? l10n.reservation_noChanges
                  : l10n.reservation_saveChanges,
            ),
    );
  }

  // Helper methods pour gérer les dropdowns

  /// Obtient tous les véhicules (disponibles + sélectionné actuel)
  List<Vehicle> _getAllVehicles(EditReservationState state) {
    final allVehicles = <Vehicle>[];

    // Seulement les vehicules de la meme categorie de prix : un autre
    // changerait le prix paye, ce que le serveur refuse
    final paidFactor = state.originalReservation?.vehicle.type.priceFactor;
    allVehicles.addAll(state.availableVehicles
        .where((v) => paidFactor == null || v.type.priceFactor == paidFactor));

    // Ajouter le véhicule sélectionné s'il n'est pas déjà dans la liste
    if (state.selectedVehicle != null) {
      final isAlreadyInList =
          allVehicles.any((v) => v.id == state.selectedVehicle!.id);
      if (!isAlreadyInList) {
        allVehicles.add(state.selectedVehicle!);
      }
    }

    return allVehicles;
  }

  /// Construit les items du dropdown véhicules
  List<DropdownMenuItem<String>> _buildVehicleItems(
      EditReservationState state) {
    return _getAllVehicles(state).map((vehicle) {
      return DropdownMenuItem(
        value: vehicle.id,
        child: Text('${vehicle.displayName} (${vehicle.color})'),
      );
    }).toList();
  }

  /// Obtient une valeur valide pour le dropdown véhicules
  String? _getValidVehicleValue(EditReservationState state) {
    if (state.selectedVehicle == null) return null;

    final allVehicles = _getAllVehicles(state);
    final exists = allVehicles.any((v) => v.id == state.selectedVehicle!.id);

    return exists ? state.selectedVehicle!.id : null;
  }
}
