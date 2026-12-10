import 'package:deneige_auto/features/reservation/domain/entities/parking_spot.dart';
import 'package:deneige_auto/features/reservation/domain/entities/vehicle.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:geocoding/geocoding.dart';
import 'package:geolocator/geolocator.dart';
import '../../../../core/config/app_config.dart';
import '../../../../core/services/tax_service.dart';
import '../../domain/usecases/create_reservation_usecase.dart';
import '../../domain/entities/reservation.dart';
import '../../domain/usecases/get_parking_spots_usecase.dart';
import '../../domain/usecases/get_reservations_usecase.dart';
import '../../domain/usecases/get_vehicules_usecase.dart';
import 'new_reservation_event.dart';
import 'new_reservation_state.dart';

class NewReservationBloc
    extends Bloc<NewReservationEvent, NewReservationState> {
  final GetVehiclesUseCase getVehicles;
  final GetParkingSpotsUseCase getParkingSpots;
  final CreateReservationUseCase createReservation;

  /// Facultatif : sert a proposer les dernieres reservations a reprendre.
  final GetReservationsUseCase? getReservations;

  /// Nombre de reservations proposees a la reprise.
  static const maxRecentReservations = 3;

  NewReservationBloc({
    required this.getVehicles,
    required this.getParkingSpots,
    required this.createReservation,
    this.getReservations,
  }) : super(const NewReservationState()) {
    on<LoadInitialData>(_onLoadInitialData);
    on<ReuseReservation>(_onReuseReservation);
    on<SelectVehicle>(_onSelectVehicle);
    on<SelectParkingSpot>(_onSelectParkingSpot);
    on<SelectDateTime>(_onSelectDateTime);
    on<ToggleServiceOption>(_onToggleServiceOption);
    on<UpdateSnowDepth>(_onUpdateSnowDepth);
    on<CalculatePrice>(_onCalculatePrice);
    on<SubmitReservation>(_onSubmitReservation);
    on<GoToNextStep>(_onGoToNextStep);
    on<GoToPreviousStep>(_onGoToPreviousStep);
    on<GoToStep>(_onGoToStep);
    on<ResetReservation>(_onResetReservation);
    on<UpdateParkingSpotNumber>(_onUpdateParkingSpotNumber);
    on<UpdateCustomLocation>(_onUpdateCustomLocation);
    on<GetCurrentLocation>(_onGetCurrentLocation);
    on<SetLocationFromAddress>(_onSetLocationFromAddress);
    on<SetLocationFromSuggestion>(_onSetLocationFromSuggestion);
    on<ClearLocation>(_onClearLocation);
    on<ClearLocationError>(_onClearLocationError);
  }

  Future<void> _onGetCurrentLocation(
    GetCurrentLocation event,
    Emitter<NewReservationState> emit,
  ) async {
    emit(state.copyWith(
      isGettingLocation: true,
      locationError: null,
      needsManualAddress: false,
    ));

    // L'ecran explique le probleme et propose la bonne action (reglages).
    void fail(LocationIssue issue) => emit(state.copyWith(
          isGettingLocation: false,
          needsManualAddress: true,
          locationIssue: issue,
        ));

    try {
      if (!await Geolocator.isLocationServiceEnabled()) {
        fail(LocationIssue.serviceDisabled);
        return;
      }

      LocationPermission permission = await Geolocator.checkPermission();
      if (permission == LocationPermission.denied) {
        permission = await Geolocator.requestPermission();
      }
      if (permission == LocationPermission.denied) {
        fail(LocationIssue.permissionDenied);
        return;
      }
      if (permission == LocationPermission.deniedForever) {
        fail(LocationIssue.permissionDeniedForever);
        return;
      }

      // Obtenir la position
      var position = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: Duration(seconds: 15),
        ),
      );

      // DEBUG: Détecter si on est sur l'émulateur (coordonnées de Mountain View, California)
      // et utiliser Trois-Rivières à la place
      double latitude = position.latitude;
      double longitude = position.longitude;

      final isEmulatorLocation =
          (position.latitude - 37.4219983).abs() < 0.01 &&
              (position.longitude - (-122.084)).abs() < 0.01;

      if (isEmulatorLocation) {
        // Utiliser les coordonnées de Trois-Rivières pour les tests
        latitude = 46.3432;
        longitude = -72.5476;
      }

      // Reverse geocoding pour obtenir l'adresse
      String? address;
      try {
        final placemarks = await placemarkFromCoordinates(
          latitude,
          longitude,
        );
        if (placemarks.isNotEmpty) {
          final p = placemarks.first;
          address = '${p.street ?? ''}, ${p.locality ?? ''}, ${p.country ?? ''}'
              .trim();
          if (address.startsWith(',')) address = address.substring(1).trim();
        }
      } catch (_) {
        // Ignorer les erreurs de reverse geocoding
        if (isEmulatorLocation) {
          address = 'Trois-Rivières, QC, Canada';
        }
      }

      emit(state.copyWith(
        isGettingLocation: false,
        locationLatitude: latitude,
        locationLongitude: longitude,
        locationAddress:
            address ?? state.customLocation ?? state.parkingSpotNumber,
        needsManualAddress: false,
        locationError: null,
      ));
    } on LocationServiceDisabledException {
      fail(LocationIssue.serviceDisabled);
    } catch (e) {
      fail(LocationIssue.unavailable);
    }
  }

  void _onSetLocationFromSuggestion(
    SetLocationFromSuggestion event,
    Emitter<NewReservationState> emit,
  ) {
    emit(state.copyWith(
      isGettingLocation: false,
      locationLatitude: event.latitude,
      locationLongitude: event.longitude,
      locationAddress: event.address,
      needsManualAddress: false,
    ));
  }

  void _onClearLocation(
    ClearLocation event,
    Emitter<NewReservationState> emit,
  ) {
    if (!state.hasValidLocation && state.locationAddress == null) return;
    emit(state.copyWith(
      clearLocation: true,
      locationIssue: state.locationIssue,
    ));
  }

  Future<void> _onSetLocationFromAddress(
    SetLocationFromAddress event,
    Emitter<NewReservationState> emit,
  ) async {
    if (event.address.trim().isEmpty) {
      emit(state.copyWith(locationError: 'Veuillez entrer une adresse valide'));
      return;
    }

    emit(state.copyWith(
      isGettingLocation: true,
      locationError: null,
    ));

    try {
      // Geocoding: convertir l'adresse en coordonnées
      final locations = await locationFromAddress(event.address);

      if (locations.isEmpty) {
        emit(state.copyWith(
          isGettingLocation: false,
          locationError:
              'Adresse non trouvée. Veuillez réessayer avec une adresse plus précise.',
        ));
        return;
      }

      final location = locations.first;
      emit(state.copyWith(
        isGettingLocation: false,
        locationLatitude: location.latitude,
        locationLongitude: location.longitude,
        locationAddress: event.address,
        needsManualAddress: false,
        locationError: null,
      ));
    } catch (e) {
      emit(state.copyWith(
        isGettingLocation: false,
        locationError:
            'Erreur lors de la recherche de l\'adresse. Veuillez réessayer.',
      ));
    }
  }

  void _onClearLocationError(
    ClearLocationError event,
    Emitter<NewReservationState> emit,
  ) {
    emit(state.copyWith(locationError: null));
  }

  Future<void> _onLoadInitialData(
    LoadInitialData event,
    Emitter<NewReservationState> emit,
  ) async {
    emit(state.copyWith(isLoadingData: true));

    try {
      // Emplacement : numero ou description tapes par le client
      final vehiclesResult = await getVehicles();
      final vehicles = vehiclesResult.fold<List<Vehicle>>(
        (failure) => [],
        (vehicles) => vehicles,
      );

      // Sans historique, la reservation se fait comme avant
      var recent = <Reservation>[];
      if (getReservations != null) {
        try {
          final result = await getReservations!();
          recent = result.fold(
            (_) => <Reservation>[],
            (list) => recentReusable(list, vehicles),
          );
        } catch (_) {}
      }

      emit(state.copyWith(
        isLoadingData: false,
        availableVehicles: vehicles,
        recentReservations: recent,
      ));
    } catch (e) {
      emit(state.copyWith(
        isLoadingData: false,
        errorMessage: 'Erreur lors du chargement des données',
      ));
    }

    final reuseFrom = event.reuseFrom;
    if (reuseFrom != null) _applyReuse(reuseFrom, emit);
  }

  /// Les dernieres reservations, une seule par vehicule + emplacement +
  /// adresse, dont le vehicule existe encore.
  static List<Reservation> recentReusable(
    List<Reservation> reservations,
    List<Vehicle> vehicles,
  ) {
    final vehicleIds = vehicles.map((v) => v.id).toSet();
    final sorted = [...reservations]
      ..sort((a, b) => b.createdAt.compareTo(a.createdAt));
    final seen = <String>{};
    final result = <Reservation>[];
    for (final r in sorted) {
      if (!vehicleIds.contains(r.vehicle.id)) continue;
      final address = r.locationAddress?.trim().toLowerCase() ?? '';
      if (address.isEmpty) continue;
      final key = '${r.vehicle.id}|${r.parkingSpot.id}|$address';
      if (!seen.add(key)) continue;
      result.add(r);
      if (result.length == maxRecentReservations) break;
    }
    return result;
  }

  void _onReuseReservation(
    ReuseReservation event,
    Emitter<NewReservationState> emit,
  ) {
    _applyReuse(event.reservation, emit);
  }

  /// Repart d'un parcours vide, rempli avec la reservation [r].
  /// La date (passee), la neige (change a chaque tempete) et le prix
  /// (tarifs actuels) ne sont pas repris.
  void _applyReuse(Reservation r, Emitter<NewReservationState> emit) {
    final vehicle =
        state.availableVehicles.where((v) => v.id == r.vehicle.id).firstOrNull;

    // L'id porte la saisie d'origine : "manual-P32" ou "custom-Devant..."
    String? spotNumber;
    String? customLocation;
    final spotId = r.parkingSpot.id;
    if (spotId.startsWith('custom-')) {
      customLocation = spotId.substring('custom-'.length).trim();
    } else if (spotId.startsWith('manual-')) {
      spotNumber = spotId.substring('manual-'.length).trim();
    } else {
      final number = r.parkingSpot.spotNumber.trim();
      if (number.isNotEmpty && number != 'N/A') spotNumber = number;
    }
    if (spotNumber != null && spotNumber.isEmpty) spotNumber = null;
    if (customLocation != null && customLocation.isEmpty) {
      customLocation = null;
    }

    final address = r.locationAddress?.trim();
    final hasAddress = address != null && address.isNotEmpty;
    final hasCoords =
        hasAddress && r.locationLatitude != null && r.locationLongitude != null;

    final hasPlace = spotNumber != null || customLocation != null;
    final step = vehicle == null || !hasPlace
        ? 0
        : hasCoords
            ? 2
            : 1;

    emit(NewReservationState(
      currentStep: step,
      availableVehicles: state.availableVehicles,
      availableParkingSpots: state.availableParkingSpots,
      recentReservations: state.recentReservations,
      selectedVehicle: vehicle,
      parkingSpotNumber: spotNumber,
      customLocation: customLocation,
      selectedOptions: List.of(r.serviceOptions),
      locationLatitude: hasCoords ? r.locationLatitude : null,
      locationLongitude: hasCoords ? r.locationLongitude : null,
      locationAddress: hasAddress ? address : null,
      reusedFromId: r.id,
      reuseVehicleMissing: vehicle == null,
    ));

    // Adresse connue sans position : on la retrouve a partir du texte
    if (hasAddress && !hasCoords) add(SetLocationFromAddress(address));
  }

  void _onSelectVehicle(
    SelectVehicle event,
    Emitter<NewReservationState> emit,
  ) {
    emit(state.copyWith(
      selectedVehicle: event.vehicle,
      reuseVehicleMissing: false,
    ));
    if (state.currentStep >= 2) {
      add(CalculatePrice());
    }
  }

  void _onSelectParkingSpot(
    SelectParkingSpot event,
    Emitter<NewReservationState> emit,
  ) {
    emit(state.copyWith(selectedParkingSpot: event.parkingSpot));
    if (state.currentStep >= 2) {
      add(CalculatePrice());
    }
  }

  void _onUpdateParkingSpotNumber(
    UpdateParkingSpotNumber event,
    Emitter<NewReservationState> emit,
  ) {
    // Un champ vide efface la valeur : sinon l'etape resterait validee.
    final spot = event.spotNumber.trim();
    emit(state.copyWith(
      parkingSpotNumber: spot.isEmpty ? null : spot,
      clearParkingSpotNumber: spot.isEmpty,
      clearCustomLocation: true,
    ));
  }

  void _onUpdateCustomLocation(
    UpdateCustomLocation event,
    Emitter<NewReservationState> emit,
  ) {
    final location = event.location.trim();
    emit(state.copyWith(
      customLocation: location.isEmpty ? null : location,
      clearCustomLocation: location.isEmpty,
      clearParkingSpotNumber: true,
    ));
  }

  void _onSelectDateTime(
    SelectDateTime event,
    Emitter<NewReservationState> emit,
  ) {
    final deadline = event.departureDateTime.subtract(
      const Duration(minutes: 30),
    );

    emit(state.copyWith(
      departureDateTime: event.departureDateTime,
      deadlineTime: deadline,
    ));

    if (state.currentStep >= 2) {
      add(CalculatePrice());
    }
  }

  void _onToggleServiceOption(
    ToggleServiceOption event,
    Emitter<NewReservationState> emit,
  ) {
    final options = List<ServiceOption>.from(state.selectedOptions);

    if (options.contains(event.option)) {
      options.remove(event.option);
    } else {
      options.add(event.option);
    }

    emit(state.copyWith(selectedOptions: options));
    add(CalculatePrice());
  }

  void _onUpdateSnowDepth(
    UpdateSnowDepth event,
    Emitter<NewReservationState> emit,
  ) {
    // null = "Je ne sais pas" : il faut effacer la valeur precedente
    emit(state.copyWith(
      snowDepthCm: event.snowDepthCm,
      clearSnowDepth: event.snowDepthCm == null,
    ));
    add(CalculatePrice());
  }

  void _onCalculatePrice(
    CalculatePrice event,
    Emitter<NewReservationState> emit,
  ) {
    // ✅ Vérifier qu'il y a un véhicule
    if (state.selectedVehicle == null) {
      return;
    }

    // ✅ Vérifier qu'il y a UNE place (spot complet OU numéro manuel OU emplacement perso)
    final hasParkingInfo = state.selectedParkingSpot != null ||
        (state.parkingSpotNumber != null &&
            state.parkingSpotNumber!.trim().isNotEmpty) ||
        (state.customLocation != null &&
            state.customLocation!.trim().isNotEmpty);

    if (!hasParkingInfo) {
      return;
    }

    double basePrice = AppConfig.basePrice;

    // ✅ Calcul du facteur véhicule
    final vehicleFactor = state.selectedVehicle!.type.priceFactor;
    final vehicleAdjustment = basePrice * (vehicleFactor - 1.0);
    double price = basePrice * vehicleFactor;

    // ✅ Calcul du facteur parking (si place complète sélectionnée, sinon facteur neutre)
    double parkingFactor = 1.0;
    double parkingAdjustment = 0;

    if (state.selectedParkingSpot != null) {
      parkingFactor = state.selectedParkingSpot!.level.priceFactor;
      parkingAdjustment = price * (parkingFactor - 1.0);
      price *= parkingFactor;
    }

    // ✅ Calcul du supplément neige
    double snowSurcharge = 0;
    if (state.snowDepthCm != null && state.snowDepthCm! > 10) {
      snowSurcharge = (state.snowDepthCm! - 10) * AppConfig.pricePerCm;
      price += snowSurcharge;
    }

    // ✅ Calcul du coût des options
    double optionsCost = 0;
    for (final option in state.selectedOptions) {
      switch (option) {
        case ServiceOption.windowScraping:
          optionsCost += AppConfig.iceRemovalSurcharge;
          break;
        case ServiceOption.doorDeicing:
          optionsCost += AppConfig.doorDeicingSurcharge;
          break;
        case ServiceOption.wheelClearance:
          optionsCost += AppConfig.wheelClearanceSurcharge;
          break;
        case ServiceOption.roofClearing:
          optionsCost += AppConfig.roofClearingSurcharge;
          break;
        case ServiceOption.saltSpreading:
          optionsCost += AppConfig.saltSpreadingSurcharge;
          break;
        case ServiceOption.lightsCleaning:
          optionsCost += AppConfig.lightsCleaningSurcharge;
          break;
        case ServiceOption.perimeterClearance:
          optionsCost += AppConfig.perimeterClearanceSurcharge;
          break;
        case ServiceOption.exhaustCheck:
          optionsCost += AppConfig.exhaustCheckSurcharge;
          break;
      }
    }
    price += optionsCost;

    // ✅ Sous-total avant taxes et frais
    final subtotal = price;

    // ✅ Frais de service et assurance
    const serviceFee = AppConfig.serviceFee;
    const insuranceFee = AppConfig.insuranceFee;
    price += serviceFee + insuranceFee;

    // ✅ Détecter la province à partir de l'adresse
    final taxService = TaxService();
    final provinceCode =
        taxService.detectProvinceFromAddress(state.locationAddress);

    // ✅ Calcul des taxes selon la province
    final taxCalc = taxService.calculateTaxes(price, provinceCode);

    final breakdown = PriceBreakdown(
      basePrice: basePrice,
      vehicleAdjustment: vehicleAdjustment,
      parkingAdjustment: parkingAdjustment,
      snowSurcharge: snowSurcharge,
      optionsCost: optionsCost,
      subtotal: subtotal,
      serviceFee: serviceFee,
      insuranceFee: insuranceFee,
      federalTax: taxCalc.federalTax,
      federalTaxRate: taxCalc.federalTaxRate,
      federalTaxName: taxCalc.federalTaxName,
      provincialTax: taxCalc.provincialTax,
      provincialTaxRate: taxCalc.provincialTaxRate,
      provincialTaxName: taxCalc.provincialTaxName,
      provinceCode: taxCalc.provinceCode,
      provinceName: taxCalc.provinceName,
      isHST: taxCalc.isHST,
      totalPrice: taxCalc.total,
    );

    emit(state.copyWith(
      calculatedPrice: taxCalc.total,
      priceBreakdown: breakdown,
    ));
  }

  Future<void> _onSubmitReservation(
    SubmitReservation event,
    Emitter<NewReservationState> emit,
  ) async {
    // Si paymentIntentId est fourni, le paiement a déjà été fait
    // On doit créer la réservation même si canSubmit retourne false
    final hasPayment = event.paymentIntentId != null;

    if (!hasPayment && !state.canSubmit) {
      debugPrint('❌ [NewReservationBloc] canSubmit=false, pas de paiement');
      return;
    }

    debugPrint(
        '📝 [NewReservationBloc] Création réservation - paymentIntentId: ${event.paymentIntentId}');

    // Vérifier que le véhicule est sélectionné
    if (state.selectedVehicle == null) {
      debugPrint('❌ [NewReservationBloc] Pas de véhicule sélectionné');
      emit(state.copyWith(
        errorMessage: 'Aucun véhicule sélectionné. Veuillez recommencer.',
      ));
      return;
    }

    // Vérifier que la localisation est disponible
    if (!state.hasValidLocation) {
      debugPrint('❌ [NewReservationBloc] Pas de localisation valide');
      emit(state.copyWith(
        errorMessage:
            'La localisation est requise. Veuillez activer le GPS ou entrer une adresse.',
        needsManualAddress: true,
      ));
      return;
    }

    // Vérifier que les dates sont définies
    if (state.departureDateTime == null || state.deadlineTime == null) {
      debugPrint('❌ [NewReservationBloc] Dates manquantes');
      emit(state.copyWith(
        errorMessage: 'Les dates de départ et limite sont requises.',
      ));
      return;
    }

    // Vérifier que le prix est calculé
    if (state.calculatedPrice == null) {
      debugPrint('❌ [NewReservationBloc] Prix non calculé');
      emit(state.copyWith(
        errorMessage: 'Le prix n\'a pas été calculé. Veuillez recommencer.',
      ));
      return;
    }

    emit(state.copyWith(isLoading: true, errorMessage: null));

    try {
      // ✅ Déterminer le parkingSpotId
      String parkingSpotId;
      if (state.selectedParkingSpot != null) {
        // Cas 1: Place complète sélectionnée
        parkingSpotId = state.selectedParkingSpot!.id;
      } else if (state.parkingSpotNumber != null &&
          state.parkingSpotNumber!.trim().isNotEmpty) {
        // Cas 2: Numéro manuel → utiliser le numéro comme ID temporaire
        parkingSpotId = 'manual-${state.parkingSpotNumber!.trim()}';
      } else if (state.customLocation != null &&
          state.customLocation!.trim().isNotEmpty) {
        // Cas 3: Emplacement personnalisé
        parkingSpotId = 'custom-${state.customLocation!.trim()}';
      } else {
        emit(state.copyWith(
          isLoading: false,
          errorMessage: 'Aucune place de parking sélectionnée',
        ));
        return;
      }

      debugPrint('📝 [NewReservationBloc] Données envoyées:');
      debugPrint('  - vehicleId: ${state.selectedVehicle!.id}');
      debugPrint('  - parkingSpotId: $parkingSpotId');
      debugPrint('  - departureTime: ${state.departureDateTime}');
      debugPrint('  - latitude: ${state.locationLatitude}');
      debugPrint('  - longitude: ${state.locationLongitude}');
      debugPrint('  - totalPrice: ${state.calculatedPrice}');

      // Utiliser la localisation stockée dans le state
      final result = await createReservation(CreateReservationParams(
        vehicleId: state.selectedVehicle!.id,
        parkingSpotId: parkingSpotId,
        departureTime: state.departureDateTime!,
        deadlineTime: state.deadlineTime!,
        serviceOptions: state.selectedOptions,
        snowDepthCm: state.snowDepthCm,
        totalPrice: state.calculatedPrice!,
        paymentMethod: event.paymentMethod,
        paymentIntentId: event.paymentIntentId,
        latitude: state.locationLatitude,
        longitude: state.locationLongitude,
        address: state.locationAddress ??
            state.customLocation ??
            state.parkingSpotNumber,
        provinceCode: state.priceBreakdown?.provinceCode,
      ));

      result.fold(
        (failure) {
          debugPrint(
              '❌ [NewReservationBloc] Erreur création: ${failure.message}');
          emit(state.copyWith(
            isLoading: false,
            errorMessage: failure.message,
          ));
        },
        (reservation) {
          debugPrint(
              '✅ [NewReservationBloc] Réservation créée: ${reservation.id}');
          emit(state.copyWith(
            isLoading: false,
            isSubmitted: true,
            reservationId: reservation.id,
          ));
        },
      );
    } catch (e) {
      debugPrint('❌ [NewReservationBloc] Exception: $e');
      emit(state.copyWith(
        isLoading: false,
        errorMessage: 'Une erreur est survenue lors de la création: $e',
      ));
    }
  }

  void _onGoToNextStep(
    GoToNextStep event,
    Emitter<NewReservationState> emit,
  ) {
    // 5 steps: 0=Vehicle/Parking, 1=Location, 2=DateTime, 3=Options, 4=Summary
    if (state.currentStep < 4) {
      final nextStep = state.currentStep + 1;
      emit(state.copyWith(currentStep: nextStep));

      // Calculer le prix quand on arrive au step 3 (options)
      if (nextStep == 3) {
        add(CalculatePrice());
      }
    }
  }

  void _onGoToStep(
    GoToStep event,
    Emitter<NewReservationState> emit,
  ) {
    // Seulement vers l'arriere : les etapes suivantes n'ont pas ete validees
    if (event.step >= 0 && event.step < state.currentStep) {
      emit(state.copyWith(currentStep: event.step));
    }
  }

  void _onGoToPreviousStep(
    GoToPreviousStep event,
    Emitter<NewReservationState> emit,
  ) {
    if (state.currentStep > 0) {
      emit(state.copyWith(currentStep: state.currentStep - 1));
    }
  }

  void _onResetReservation(
    ResetReservation event,
    Emitter<NewReservationState> emit,
  ) {
    emit(const NewReservationState());
  }
}
