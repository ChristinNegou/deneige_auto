import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import '../../../../core/errors/exceptions.dart';
import '../models/payment_model.dart';
import '../models/payment_method_model.dart';

/// Contrat du datasource distant pour les opérations de paiement.
/// Gère l'historique des paiements, les méthodes Stripe et les remboursements.
abstract class PaymentRemoteDataSource {
  /// Récupère l'historique des paiements à partir des réservations
  Future<List<PaymentModel>> getPaymentHistory();

  Future<List<PaymentMethodModel>> getPaymentMethods();
  Future<void> savePaymentMethod({
    required String paymentMethodId,
    bool setAsDefault = false,
  });
  Future<void> deletePaymentMethod(String paymentMethodId);
  Future<void> setDefaultPaymentMethod(String paymentMethodId);
}

/// Implémentation du datasource distant pour les paiements via l'API REST.
/// Convertit les réservations en historique de paiements et gère les méthodes Stripe.
class PaymentRemoteDataSourceImpl implements PaymentRemoteDataSource {
  final Dio dio;

  PaymentRemoteDataSourceImpl({required this.dio});

  @override

  /// Récupère l'historique via l'endpoint réservations et filtre les paiements effectués.
  /// Inclut les réservations payées, remboursées ou ayant un paymentIntentId Stripe.
  Future<List<PaymentModel>> getPaymentHistory() async {
    try {
      // Use existing reservations endpoint
      final response = await dio.get('/reservations');

      if (response.statusCode == 200) {
        final data = response.data;
        List<dynamic> reservations;

        // Handle different response structures
        if (data is Map<String, dynamic>) {
          // L'API renvoie { success: true, reservations: [...] }
          if (data['reservations'] != null) {
            reservations = data['reservations'] as List;
          } else if (data['data'] != null) {
            reservations = data['data'] as List;
          } else {
            reservations = [];
          }
        } else if (data is List) {
          reservations = data;
        } else {
          reservations = [];
        }

        debugPrint(
            '📊 [PaymentHistory] Total réservations: ${reservations.length}');

        // Convert reservations to payments (only paid ones)
        final payments = <PaymentModel>[];
        for (final reservation in reservations) {
          if (reservation is Map<String, dynamic>) {
            final status = reservation['paymentStatus'];
            final paymentIntentId = reservation['paymentIntentId'];
            final totalPrice = reservation['totalPrice'];

            debugPrint(
                '📊 [PaymentHistory] Réservation ${reservation['_id']}: paymentStatus=$status, paymentIntentId=$paymentIntentId, totalPrice=$totalPrice');

            // Inclure si:
            // 1. paymentStatus est 'paid', 'refunded', ou 'partially_refunded'
            // 2. OU paymentIntentId existe (paiement effectué même si status mal enregistré)
            final isPaid = status == 'paid' ||
                status == 'refunded' ||
                status == 'partially_refunded';
            final hasPaymentIntent = paymentIntentId != null &&
                paymentIntentId.toString().isNotEmpty &&
                paymentIntentId.toString() != 'null';

            if (isPaid || hasPaymentIntent) {
              payments.add(PaymentModel.fromReservation(reservation));
              debugPrint('   ✅ Ajouté à l\'historique des paiements');
            } else {
              debugPrint('   ❌ Non inclus (pas de paiement détecté)');
            }
          }
        }

        debugPrint('📊 [PaymentHistory] Paiements trouvés: ${payments.length}');
        return payments;
      } else {
        throw ServerException(
          message: 'Erreur lors de la récupération de l\'historique',
          statusCode: response.statusCode,
        );
      }
    } on DioException catch (e) {
      if (e.type == DioExceptionType.connectionTimeout ||
          e.type == DioExceptionType.receiveTimeout) {
        throw const NetworkException(message: 'Délai de connexion dépassé');
      }
      throw NetworkException(message: e.message ?? 'Erreur réseau');
    }
  }

  @override
  Future<List<PaymentMethodModel>> getPaymentMethods() async {
    try {
      final response = await dio.get('/payments/payment-methods');

      if (response.statusCode == 200 && response.data['success'] == true) {
        final methods = (response.data['paymentMethods'] as List)
            .map((json) => PaymentMethodModel.fromStripeJson(json))
            .toList();
        return methods;
      } else {
        throw ServerException(
          message: 'Erreur lors de la récupération des méthodes de paiement',
          statusCode: response.statusCode,
        );
      }
    } on DioException catch (e) {
      throw NetworkException(message: e.message ?? 'Erreur réseau');
    }
  }

  @override
  Future<void> savePaymentMethod({
    required String paymentMethodId,
    bool setAsDefault = false,
  }) async {
    try {
      final response = await dio.post(
        '/payments/payment-methods',
        data: {
          'paymentMethodId': paymentMethodId,
          'setAsDefault': setAsDefault,
        },
      );

      if (response.statusCode != 200 || response.data['success'] != true) {
        throw ServerException(
          message: response.data['message'] ?? 'Erreur lors de l\'ajout',
          statusCode: response.statusCode,
        );
      }
    } on DioException catch (e) {
      throw NetworkException(message: e.message ?? 'Erreur réseau');
    }
  }

  @override
  Future<void> deletePaymentMethod(String paymentMethodId) async {
    try {
      final response =
          await dio.delete('/payments/payment-methods/$paymentMethodId');

      if (response.statusCode != 200 || response.data['success'] != true) {
        throw ServerException(
          message: response.data['message'] ?? 'Erreur lors de la suppression',
          statusCode: response.statusCode,
        );
      }
    } on DioException catch (e) {
      throw NetworkException(message: e.message ?? 'Erreur réseau');
    }
  }

  @override
  Future<void> setDefaultPaymentMethod(String paymentMethodId) async {
    try {
      final response =
          await dio.patch('/payments/payment-methods/$paymentMethodId/default');

      if (response.statusCode != 200 || response.data['success'] != true) {
        throw ServerException(
          message: response.data['message'] ?? 'Erreur lors de la mise à jour',
          statusCode: response.statusCode,
        );
      }
    } on DioException catch (e) {
      throw NetworkException(message: e.message ?? 'Erreur réseau');
    }
  }
}
