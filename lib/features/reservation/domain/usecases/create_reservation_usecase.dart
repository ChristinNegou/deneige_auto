import 'package:dartz/dartz.dart';
import '../../../../core/errors/failures.dart';
import '../../../../core/config/app_config.dart';
import '../entities/reservation.dart';
import '../repositories/reservation_repository.dart';

class CreateReservationUseCase {
  final ReservationRepository repository;

  CreateReservationUseCase(this.repository);

  Future<Either<Failure, Reservation>> call(
      CreateReservationParams params) async {
    // Validation supplémentaire côté domaine
    final validation = _validateParams(params);
    if (validation != null) {
      return Left(ValidationFailure(message: validation));
    }

    // Appeler le repository
    return await repository.createReservation(
      vehicleId: params.vehicleId,
      parkingSpotId: params.parkingSpotId,
      departureTime: params.departureTime,
      deadlineTime: params.deadlineTime,
      serviceOptions: params.serviceOptions.map((e) => e.name).toList(),
      snowDepthCm: params.snowDepthCm,
      totalPrice: params.totalPrice,
      paymentMethod: params.paymentMethod,
      paymentIntentId: params.paymentIntentId,
      latitude: params.latitude,
      longitude: params.longitude,
      address: params.address,
      provinceCode: params.provinceCode,
    );
  }

  /// Le delai avant le depart est verifie a l'etape de l'horaire puis par le
  /// serveur : ici, apres le paiement, un refus local laisserait le client
  /// debite sans reservation (le serveur, lui, rembourse s'il refuse).
  String? _validateParams(CreateReservationParams params) {
    if (params.totalPrice <= 0) {
      return 'Le prix doit être supérieur à 0';
    }

    return null;
  }
}

class CreateReservationParams {
  final String vehicleId;
  final String parkingSpotId;
  final DateTime departureTime;
  final DateTime deadlineTime;
  final List<ServiceOption> serviceOptions;
  final int? snowDepthCm;
  final double totalPrice;
  final String paymentMethod;
  final String? paymentIntentId;
  // Localisation GPS pour le système déneigeur
  final double? latitude;
  final double? longitude;
  final String? address;

  /// Province des taxes du prix (TaxService), pour que le serveur separe
  /// les taxes du prix du service.
  final String? provinceCode;

  CreateReservationParams({
    required this.vehicleId,
    required this.parkingSpotId,
    required this.departureTime,
    required this.deadlineTime,
    required this.serviceOptions,
    this.snowDepthCm,
    required this.totalPrice,
    required this.paymentMethod,
    this.paymentIntentId,
    this.latitude,
    this.longitude,
    this.address,
    this.provinceCode,
  });
}
