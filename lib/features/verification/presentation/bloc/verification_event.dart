import 'dart:io';

import 'package:equatable/equatable.dart';

/// Classe de base des événements de vérification d'identité.
abstract class VerificationEvent extends Equatable {
  const VerificationEvent();

  @override
  List<Object?> get props => [];
}

class LoadVerificationStatus extends VerificationEvent {
  /// Rechargement en arriere-plan : garde l'etat affiche pendant la requete
  /// et en cas d'echec (pas de clignotement ni d'erreur a l'ecran).
  final bool silent;

  const LoadVerificationStatus({this.silent = false});

  @override
  List<Object?> get props => [silent];
}

/// Événement de soumission des documents de vérification (pièce d'identité + selfie).
class SubmitVerification extends VerificationEvent {
  final File idFront;
  final File? idBack;
  final File selfie;

  const SubmitVerification({
    required this.idFront,
    this.idBack,
    required this.selfie,
  });

  @override
  List<Object?> get props => [idFront, idBack, selfie];
}

class ResetVerificationState extends VerificationEvent {
  const ResetVerificationState();
}
