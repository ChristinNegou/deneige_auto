import 'package:deneige_auto/core/di/injection_container.dart';
import 'package:deneige_auto/core/network/dio_client.dart';
import 'package:deneige_auto/features/snow_worker/presentation/pages/worker_payments_tab.dart';
import 'package:deneige_auto/l10n/app_localizations.dart';
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// Client HTTP qui repond avec des donnees fixes, par chemin.
class _FakeDioClient implements DioClient {
  final Map<String, Object> responses;
  late final Dio _dio;

  _FakeDioClient(this.responses) {
    _dio = Dio(BaseOptions(baseUrl: 'http://test/api'));
    _dio.interceptors.add(InterceptorsWrapper(onRequest: (options, handler) {
      final data = responses[options.path];
      if (data == null) {
        handler.reject(DioException(
          requestOptions: options,
          response: Response(requestOptions: options, statusCode: 404),
          type: DioExceptionType.badResponse,
        ));
      } else {
        handler.resolve(
            Response(requestOptions: options, statusCode: 200, data: data));
      }
    }));
  }

  @override
  Dio get dio => _dio;
}

Future<void> _pumpTab(
    WidgetTester tester, Map<String, Object> responses) async {
  await sl.reset();
  sl.registerSingleton<DioClient>(_FakeDioClient(responses));
  await tester.pumpWidget(MaterialApp(
    localizationsDelegates: AppLocalizations.localizationsDelegates,
    supportedLocales: AppLocalizations.supportedLocales,
    locale: const Locale('fr'),
    home: const Scaffold(body: WorkerPaymentsTab()),
  ));
  await tester.pumpAndSettle();
}

void main() {
  tearDown(() => sl.reset());

  testWidgets(
      'montre les versements à venir, compensation comprise, même sans compte de paiement',
      (tester) async {
    await _pumpTab(tester, {
      '/stripe-connect/account-status': {'hasAccount': false},
      '/payments/payouts/pending': {
        'pendingPayouts': [
          {
            'type': 'cancellation_compensation',
            'expectedAmount': 15,
            'cancelledAt': '2026-12-01T15:00:00.000Z',
            'status': 'pending_account',
          },
          {
            'type': 'job',
            'expectedAmount': 30,
            'completedAt': '2026-12-02T15:00:00.000Z',
            'status': 'held',
          },
        ],
      },
    });

    expect(find.text('Versements à venir'), findsOneWidget);
    expect(find.text("Compensation d'annulation"), findsOneWidget);
    expect(find.text('Déneigement'), findsOneWidget);
    expect(find.textContaining('15,00'), findsOneWidget);
    expect(find.textContaining('30,00'), findsOneWidget);
    expect(find.textContaining('Versé dès que vos paiements sont configurés'),
        findsOneWidget);
    expect(find.textContaining('Bloqué pendant une contestation du client'),
        findsOneWidget);
    // Le reste de l'ecran est toujours la
    expect(find.text('Configurez vos paiements'), findsOneWidget);
  });

  testWidgets(
      'cache la section quand rien n’est à venir ou si elle ne charge pas',
      (tester) async {
    await _pumpTab(tester, {
      '/stripe-connect/account-status': {'hasAccount': false},
      // /payments/payouts/pending absent : erreur 404
    });

    expect(find.text('Versements à venir'), findsNothing);
    expect(find.text('Configurez vos paiements'), findsOneWidget);
  });
}
