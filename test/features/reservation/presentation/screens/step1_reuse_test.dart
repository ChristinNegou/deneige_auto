import 'package:dartz/dartz.dart';
import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:deneige_auto/features/reservation/presentation/bloc/new_reservation_bloc.dart';
import 'package:deneige_auto/features/reservation/presentation/bloc/new_reservation_event.dart';
import 'package:deneige_auto/features/reservation/presentation/screens/steps/step1_vehicule_parking.dart';
import 'package:deneige_auto/l10n/app_localizations.dart';

import '../../../../fixtures/reservation_fixtures.dart';
import '../../../../mocks/mock_usecases.dart';

void main() {
  late NewReservationBloc bloc;
  late MockGetVehiclesUseCase getVehicles;
  late MockGetReservationsUseCase getReservations;

  final car = ReservationFixtures.createVehicle(id: 'v1');
  final previous = ReservationFixtures.createCompleted(id: 'r1').copyWith(
    vehicle: car,
    parkingSpot: ReservationFixtures.createParkingSpot(
        id: 'manual-P32', spotNumber: 'P32'),
    locationAddress: '123 rue Principale, Trois-Rivières',
    locationLatitude: 46.34,
    locationLongitude: -72.54,
  );

  setUp(() {
    getVehicles = MockGetVehiclesUseCase();
    getReservations = MockGetReservationsUseCase();
    when(() => getVehicles()).thenAnswer((_) async => Right([car]));
    when(() => getReservations(upcoming: any(named: 'upcoming')))
        .thenAnswer((_) async => Right([previous]));
    bloc = NewReservationBloc(
      getVehicles: getVehicles,
      getParkingSpots: MockGetParkingSpotsUseCase(),
      createReservation: MockCreateReservationUseCase(),
      getReservations: getReservations,
    );
  });

  tearDown(() => bloc.close());

  Future<void> pumpStep(WidgetTester tester) async {
    await tester.pumpWidget(MaterialApp(
      localizationsDelegates: AppLocalizations.localizationsDelegates,
      supportedLocales: AppLocalizations.supportedLocales,
      locale: const Locale('fr'),
      home: Scaffold(
        body: BlocProvider.value(
            value: bloc, child: const Step1VehicleParkingScreen()),
      ),
    ));
    await tester.pumpAndSettle();
  }

  testWidgets('offers past reservations and fills everything on tap',
      (tester) async {
    bloc.add(const LoadInitialData());
    await tester.runAsync(() => bloc.stream.firstWhere(
        (s) => !s.isLoadingData && s.recentReservations.isNotEmpty));
    await pumpStep(tester);

    expect(find.text('Reprendre une réservation'), findsOneWidget);
    expect(find.text('123 rue Principale, Trois-Rivières'), findsOneWidget);

    await tester.tap(find.text('123 rue Principale, Trois-Rivières'));
    await tester.pumpAndSettle();

    expect(bloc.state.reusedFromId, 'r1');
    expect(bloc.state.currentStep, 2);
  });

  testWidgets('shows the spot number again when coming back to the step',
      (tester) async {
    bloc.add(const UpdateParkingSpotNumber('B-12'));
    await tester.pump();
    await pumpStep(tester);

    expect(find.widgetWithText(TextField, 'B-12'), findsOneWidget);
  });
}
