import 'package:dartz/dartz.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:deneige_auto/core/config/app_config.dart';
import 'package:deneige_auto/core/errors/failures.dart';
import 'package:deneige_auto/features/reservation/domain/entities/reservation.dart';
import 'package:deneige_auto/features/reservation/presentation/bloc/new_reservation_bloc.dart';
import 'package:deneige_auto/features/reservation/presentation/bloc/new_reservation_event.dart';
import 'package:deneige_auto/features/reservation/presentation/bloc/new_reservation_state.dart';

import '../../../../mocks/mock_usecases.dart';
import '../../../../fixtures/reservation_fixtures.dart';

/// Reprise d'une reservation deja faite : vehicule, emplacement, adresse et
/// options repris ; date, neige et prix refaits.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late MockGetVehiclesUseCase getVehicles;
  late MockGetParkingSpotsUseCase getParkingSpots;
  late MockCreateReservationUseCase createReservation;
  late MockGetReservationsUseCase getReservations;

  final car = ReservationFixtures.createVehicle(id: 'v1');
  final truck = ReservationFixtures.createVehicle(id: 'v2', model: 'F-150');

  Reservation past({
    String id = 'r1',
    String vehicleId = 'v1',
    String spotId = 'manual-P32',
    String spotNumber = 'P32',
    String? address = '123 rue Principale, Trois-Rivières, QC',
    double? lat = 46.34,
    double? lng = -72.54,
    DateTime? createdAt,
    List<ServiceOption> options = const [ServiceOption.roofClearing],
  }) {
    return ReservationFixtures.createCompleted(id: id).copyWith(
      vehicle: ReservationFixtures.createVehicle(id: vehicleId),
      parkingSpot: ReservationFixtures.createParkingSpot(
          id: spotId, spotNumber: spotNumber),
      locationAddress: address,
      locationLatitude: lat,
      locationLongitude: lng,
      serviceOptions: options,
      snowDepthCm: 25,
      createdAt: createdAt,
    );
  }

  NewReservationBloc build({List<Reservation> history = const []}) {
    when(() => getVehicles()).thenAnswer((_) async => Right([car, truck]));
    when(() => getReservations(upcoming: any(named: 'upcoming')))
        .thenAnswer((_) async => Right(history));
    return NewReservationBloc(
      getVehicles: getVehicles,
      getParkingSpots: getParkingSpots,
      createReservation: createReservation,
      getReservations: getReservations,
    );
  }

  Future<NewReservationState> settle(NewReservationBloc bloc) async {
    await Future<void>.delayed(const Duration(milliseconds: 50));
    return bloc.state;
  }

  setUp(() {
    getVehicles = MockGetVehiclesUseCase();
    getParkingSpots = MockGetParkingSpotsUseCase();
    createReservation = MockCreateReservationUseCase();
    getReservations = MockGetReservationsUseCase();
  });

  test('reprend vehicule, place, adresse et options, puis va a l horaire',
      () async {
    final bloc = build()..add(LoadInitialData(reuseFrom: past()));
    final s = await settle(bloc);

    expect(s.currentStep, 2);
    expect(s.selectedVehicle?.id, 'v1');
    expect(s.parkingSpotNumber, 'P32');
    expect(s.customLocation, isNull);
    expect(s.locationAddress, '123 rue Principale, Trois-Rivières, QC');
    expect(s.locationLatitude, 46.34);
    expect(s.selectedOptions, [ServiceOption.roofClearing]);
    expect(s.reusedFromId, 'r1');
    expect(s.canProceedStep1, isTrue);
    expect(s.canProceedStep2, isTrue);
    await bloc.close();
  });

  test('ne reprend ni la date, ni la neige, ni le prix', () async {
    final bloc = build()..add(LoadInitialData(reuseFrom: past()));
    final s = await settle(bloc);

    expect(s.departureDateTime, isNull);
    expect(s.deadlineTime, isNull);
    expect(s.snowDepthCm, isNull);
    expect(s.calculatedPrice, isNull);
    expect(s.canProceedStep3, isFalse);
    await bloc.close();
  });

  test('le prix est recalcule avec les tarifs actuels', () async {
    final bloc = build()..add(LoadInitialData(reuseFrom: past()));
    await settle(bloc);
    bloc.add(SelectDateTime(DateTime.now().add(const Duration(days: 1))));
    bloc.add(GoToNextStep());
    final s = await settle(bloc);

    expect(s.calculatedPrice, isNotNull);
    expect(s.priceBreakdown!.optionsCost, AppConfig.roofClearingSurcharge);
    expect(s.priceBreakdown!.snowSurcharge, 0);
    await bloc.close();
  });

  test('emplacement decrit : la description est reprise', () async {
    final bloc = build()
      ..add(LoadInitialData(
          reuseFrom:
              past(spotId: 'custom-Devant le bâtiment A', spotNumber: 'x')));
    final s = await settle(bloc);

    expect(s.customLocation, 'Devant le bâtiment A');
    expect(s.parkingSpotNumber, isNull);
    await bloc.close();
  });

  test('vehicule supprime : reste a l etape 1 avec le reste rempli', () async {
    final bloc = build()
      ..add(LoadInitialData(reuseFrom: past(vehicleId: 'gone')));
    var s = await settle(bloc);

    expect(s.currentStep, 0);
    expect(s.selectedVehicle, isNull);
    expect(s.reuseVehicleMissing, isTrue);
    expect(s.parkingSpotNumber, 'P32');
    expect(s.hasValidLocation, isTrue);

    bloc.add(SelectVehicle(truck));
    s = await settle(bloc);
    expect(s.reuseVehicleMissing, isFalse);
    expect(s.canProceedStep1, isTrue);
    await bloc.close();
  });

  test('adresse sans position : etape adresse, texte garde', () async {
    final bloc = build()
      ..add(LoadInitialData(reuseFrom: past(lat: null, lng: null)));
    final s = await settle(bloc);

    expect(s.currentStep, 1);
    expect(s.locationAddress, '123 rue Principale, Trois-Rivières, QC');
    expect(s.hasValidLocation, isFalse);
    await bloc.close();
  });

  test('propose les 3 dernieres reservations distinctes et utilisables',
      () async {
    final day = DateTime(2026, 12, 1);
    final history = [
      past(id: 'old', createdAt: day),
      // Meme vehicule + place + adresse que "old" : doublon
      past(id: 'dup', createdAt: day.add(const Duration(days: 1))),
      past(
          id: 'other-address',
          address: '9 rue Notre-Dame, Québec, QC',
          createdAt: day.add(const Duration(days: 2))),
      past(
          id: 'truck',
          vehicleId: 'v2',
          createdAt: day.add(const Duration(days: 3))),
      past(
          id: 'deleted-vehicle',
          vehicleId: 'gone',
          createdAt: day.add(const Duration(days: 4))),
      past(
          id: 'no-address',
          address: null,
          createdAt: day.add(const Duration(days: 5))),
    ];
    final bloc = build(history: history)..add(const LoadInitialData());
    final s = await settle(bloc);

    expect(s.recentReservations.map((r) => r.id),
        ['truck', 'other-address', 'dup']);
    await bloc.close();
  });

  test('reprise depuis la liste de l etape 1', () async {
    final bloc = build(history: [past(id: 'r9')])..add(const LoadInitialData());
    var s = await settle(bloc);
    expect(s.currentStep, 0);

    bloc.add(ReuseReservation(s.recentReservations.first));
    s = await settle(bloc);
    expect(s.currentStep, 2);
    expect(s.reusedFromId, 'r9');
    // La liste reste disponible si le client revient en arriere
    expect(s.recentReservations, hasLength(1));
    await bloc.close();
  });

  test('historique indisponible : la reservation se fait comme avant',
      () async {
    when(() => getVehicles()).thenAnswer((_) async => Right([car]));
    when(() => getReservations(upcoming: any(named: 'upcoming')))
        .thenAnswer((_) async => const Left(ServerFailure(message: 'down')));
    final bloc = NewReservationBloc(
      getVehicles: getVehicles,
      getParkingSpots: getParkingSpots,
      createReservation: createReservation,
      getReservations: getReservations,
    )..add(const LoadInitialData());
    final s = await settle(bloc);

    expect(s.availableVehicles, [car]);
    expect(s.recentReservations, isEmpty);
    expect(s.errorMessage, isNull);
    await bloc.close();
  });
}
