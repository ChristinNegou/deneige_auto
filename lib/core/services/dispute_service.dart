import 'dart:io';
import 'package:dio/dio.dart';
import '../network/dio_client.dart';

/// Types de litiges disponibles
enum DisputeType {
  noShow('no_show', 'Déneigeur non venu'),
  incompleteWork('incomplete_work', 'Travail incomplet'),
  qualityIssue('quality_issue', 'Qualité insuffisante'),
  lateArrival('late_arrival', 'Retard important'),
  damage('damage', 'Dommage causé'),
  wrongLocation('wrong_location', 'Mauvais emplacement'),
  overcharge('overcharge', 'Surfacturation'),
  unprofessional('unprofessional', 'Comportement inapproprié'),
  // Ouvert d'office quand le deneigeur annule (vehicule introuvable)
  vehicleNotFound('vehicle_not_found', 'Véhicule introuvable'),
  other('other', 'Autre');

  final String value;
  final String label;

  const DisputeType(this.value, this.label);

  static DisputeType fromValue(String value) {
    return DisputeType.values.firstWhere(
      (e) => e.value == value,
      orElse: () => DisputeType.other,
    );
  }
}

/// Statuts des litiges
enum DisputeStatus {
  open('open', 'Ouvert'),
  underReview('under_review', 'En examen'),
  pendingResponse('pending_response', 'En attente de réponse'),
  resolved('resolved', 'Résolu'),
  closed('closed', 'Fermé'),
  appealed('appealed', 'En appel'),
  escalated('escalated', 'Escaladé');

  final String value;
  final String label;

  const DisputeStatus(this.value, this.label);

  static DisputeStatus fromValue(String value) {
    return DisputeStatus.values.firstWhere(
      (e) => e.value == value,
      orElse: () => DisputeStatus.open,
    );
  }
}

/// Modèle de preuve photo
class DisputePhoto {
  final String url;
  final DateTime? uploadedAt;
  final String? description;

  DisputePhoto({
    required this.url,
    this.uploadedAt,
    this.description,
  });

  factory DisputePhoto.fromJson(Map<String, dynamic> json) {
    return DisputePhoto(
      url: json['url'] ?? '',
      uploadedAt: json['uploadedAt'] != null
          ? DateTime.tryParse(json['uploadedAt'])
          : null,
      description: json['description'],
    );
  }
}

/// Modèle de constat clé de l'analyse IA
class AIKeyFinding {
  final String category;
  final String finding;
  final String
      impact; // 'favorable_claimant', 'favorable_respondent', 'neutral'

  AIKeyFinding({
    required this.category,
    required this.finding,
    required this.impact,
  });

  factory AIKeyFinding.fromJson(Map<String, dynamic> json) {
    return AIKeyFinding(
      category: json['category'] ?? '',
      finding: json['finding'] ?? '',
      impact: json['impact'] ?? 'neutral',
    );
  }
}

/// Modèle d'analyse IA
class DisputeAIAnalysis {
  final int? evidenceStrength; // 0-100
  final String? recommendedDecision;
  final double? confidence; // 0-1
  final String? reasoning;
  final List<String> riskFactors;
  final int? suggestedRefundPercent; // 0-100
  final String? suggestedPenalty;
  final List<AIKeyFinding> keyFindings;
  final DateTime? analyzedAt;
  final bool reviewedByAdmin;

  DisputeAIAnalysis({
    this.evidenceStrength,
    this.recommendedDecision,
    this.confidence,
    this.reasoning,
    this.riskFactors = const [],
    this.suggestedRefundPercent,
    this.suggestedPenalty,
    this.keyFindings = const [],
    this.analyzedAt,
    this.reviewedByAdmin = false,
  });

  factory DisputeAIAnalysis.fromJson(Map<String, dynamic> json) {
    return DisputeAIAnalysis(
      evidenceStrength: json['evidenceStrength'],
      recommendedDecision: json['recommendedDecision'],
      confidence: (json['confidence'] as num?)?.toDouble(),
      reasoning: json['reasoning'],
      riskFactors: (json['riskFactors'] as List<dynamic>?)
              ?.map((e) => e.toString())
              .toList() ??
          [],
      suggestedRefundPercent: json['suggestedRefundPercent'],
      suggestedPenalty: json['suggestedPenalty'],
      keyFindings: (json['keyFindings'] as List<dynamic>?)
              ?.map((e) => AIKeyFinding.fromJson(e))
              .toList() ??
          [],
      analyzedAt: json['analyzedAt'] != null
          ? DateTime.tryParse(json['analyzedAt'])
          : null,
      reviewedByAdmin: json['reviewedByAdmin'] ?? false,
    );
  }
}

/// Message entre l'equipe et l'utilisateur, dans le fil de ce litige.
/// Chaque partie ne recoit que son propre fil.
class DisputeMessage {
  final String id;

  /// 'admin', 'client' ou 'worker'
  final String authorRole;
  final String text;
  final DateTime createdAt;

  const DisputeMessage({
    required this.id,
    required this.authorRole,
    required this.text,
    required this.createdAt,
  });

  bool get fromTeam => authorRole == 'admin';

  factory DisputeMessage.fromJson(Map<String, dynamic> json) => DisputeMessage(
        id: (json['_id'] ?? json['id'] ?? '').toString(),
        authorRole: json['authorRole'] ?? 'admin',
        text: json['text'] ?? '',
        createdAt: DateTime.tryParse(json['createdAt'] ?? '')?.toLocal() ??
            DateTime.now(),
      );

  static List<DisputeMessage> listFrom(dynamic json) => json is List
      ? json
          .whereType<Map>()
          .map((m) => DisputeMessage.fromJson(Map<String, dynamic>.from(m)))
          .toList()
      : const [];
}

/// Modèle de litige
class Dispute {
  final String id;
  final DisputeType type;
  final DisputeStatus status;
  final String reservationId;
  final String description;
  final double claimedAmount;
  final String priority;
  final DateTime createdAt;
  final DateTime? responseDeadline;
  final DateTime? resolutionDeadline;
  final Map<String, dynamic>? claimant;
  final Map<String, dynamic>? respondent;
  final Map<String, dynamic>? resolution;
  final Map<String, dynamic>? response;
  final bool? autoResolutionEligible;
  // Nouveaux champs
  final List<DisputePhoto> evidencePhotos;
  final List<DisputePhoto> responsePhotos;
  final DisputeAIAnalysis? aiAnalysis;

  /// Echanges avec l'equipe (fil de l'utilisateur connecte seulement).
  final List<DisputeMessage> messages;

  Dispute({
    required this.id,
    required this.type,
    required this.status,
    required this.reservationId,
    required this.description,
    required this.claimedAmount,
    required this.priority,
    required this.createdAt,
    this.responseDeadline,
    this.resolutionDeadline,
    this.claimant,
    this.respondent,
    this.resolution,
    this.response,
    this.autoResolutionEligible,
    this.evidencePhotos = const [],
    this.responsePhotos = const [],
    this.aiAnalysis,
    this.messages = const [],
  });

  factory Dispute.fromJson(Map<String, dynamic> json) {
    // Parser les photos de preuves
    List<DisputePhoto> evidencePhotos = [];
    if (json['evidence']?['photos'] != null) {
      evidencePhotos = (json['evidence']['photos'] as List<dynamic>)
          .map((e) => DisputePhoto.fromJson(e))
          .toList();
    }

    // Parser les photos de réponse
    List<DisputePhoto> responsePhotos = [];
    if (json['response']?['photos'] != null) {
      responsePhotos = (json['response']['photos'] as List<dynamic>)
          .map((e) => DisputePhoto.fromJson(e))
          .toList();
    }

    // Parser l'analyse IA
    DisputeAIAnalysis? aiAnalysis;
    if (json['aiAnalysis'] != null &&
        json['aiAnalysis']['analyzedAt'] != null) {
      aiAnalysis = DisputeAIAnalysis.fromJson(json['aiAnalysis']);
    }

    return Dispute(
      id: json['_id'] ?? json['id'] ?? '',
      type: DisputeType.fromValue(json['type'] ?? 'other'),
      status: DisputeStatus.fromValue(json['status'] ?? 'open'),
      // Reservation remplie par le serveur (objet) ou simple identifiant
      reservationId: (json['reservation'] is Map
                  ? json['reservation']['_id']
                  : json['reservation'])
              ?.toString() ??
          '',
      description: json['description'] ?? '',
      claimedAmount: (json['claimedAmount'] ?? 0).toDouble(),
      priority: json['priority'] ?? 'medium',
      createdAt: DateTime.tryParse(json['createdAt'] ?? '') ?? DateTime.now(),
      responseDeadline: json['deadlines']?['responseDeadline'] != null
          ? DateTime.tryParse(json['deadlines']['responseDeadline'])
          : null,
      resolutionDeadline: json['deadlines']?['resolutionDeadline'] != null
          ? DateTime.tryParse(json['deadlines']['resolutionDeadline'])
          : null,
      claimant: json['claimant'],
      respondent: json['respondent'],
      resolution: json['resolution'],
      response: json['response'],
      autoResolutionEligible: json['autoResolution']?['eligible'],
      evidencePhotos: evidencePhotos,
      responsePhotos: responsePhotos,
      aiAnalysis: aiAnalysis,
      messages: DisputeMessage.listFrom(json['messages']),
    );
  }

  bool get isOpen =>
      status == DisputeStatus.open ||
      status == DisputeStatus.underReview ||
      status == DisputeStatus.pendingResponse;

  bool get canRespond =>
      status == DisputeStatus.open || status == DisputeStatus.pendingResponse;

  bool get canAppeal => status == DisputeStatus.resolved;

  /// On peut ecrire a l'equipe tant que le litige n'est pas termine.
  bool get canMessageTeam =>
      status != DisputeStatus.resolved && status != DisputeStatus.closed;

  bool get hasResponse => response != null && response!['text'] != null;

  bool get hasEvidence => evidencePhotos.isNotEmpty;

  bool get hasAIAnalysis => aiAnalysis != null;

  /// Identifiant d'une partie : `user` est un objet si le serveur l'a
  /// rempli, sinon directement l'identifiant.
  static String? _partyUserId(Map<String, dynamic>? party) {
    final user = party?['user'];
    if (user is Map) return (user['_id'] ?? user['id'])?.toString();
    return user?.toString();
  }

  static String? _partyName(Map<String, dynamic>? party) {
    final user = party?['user'];
    if (user is! Map) return null;
    final name = '${user['firstName'] ?? ''} ${user['lastName'] ?? ''}'.trim();
    return name.isEmpty ? null : name;
  }

  String? get claimantUserId => _partyUserId(claimant);
  String? get respondentUserId => _partyUserId(respondent);
  String? get claimantName => _partyName(claimant);

  /// Le defendeur est le seul a pouvoir repondre au litige.
  bool isRespondent(String? userId) =>
      userId != null && userId == respondentUserId;

  bool isClaimant(String? userId) => userId != null && userId == claimantUserId;
}

/// Service pour gérer les litiges
class DisputeService {
  final Dio _dio;

  DisputeService({required DioClient dioClient}) : _dio = dioClient.dio;

  // ============== PHOTO UPLOAD ==============

  /// Upload des photos pour un litige
  /// Retourne la liste des URLs des photos uploadées
  Future<List<String>> uploadPhotos(List<File> photos) async {
    if (photos.isEmpty) return [];

    final formData = FormData();
    for (final photo in photos) {
      final fileName = photo.path.split('/').last;
      formData.files.add(
        MapEntry(
          'photos',
          await MultipartFile.fromFile(photo.path, filename: fileName),
        ),
      );
    }

    final response = await _dio.post(
      '/disputes/upload-photos',
      data: formData,
      options: Options(contentType: 'multipart/form-data'),
    );

    final List<dynamic> urls = response.data['urls'] ?? [];
    return urls.cast<String>();
  }

  // ============== CLIENT ENDPOINTS ==============

  /// Signaler un no-show (déneigeur pas venu)
  Future<Map<String, dynamic>> reportNoShow({
    required String reservationId,
    String? description,
    List<String>? photos,
    Map<String, double>? gpsLocation,
  }) async {
    final response = await _dio.post(
      '/disputes/report-no-show/$reservationId',
      data: {
        if (description != null) 'description': description,
        if (photos != null) 'photos': photos,
        if (gpsLocation != null) 'gpsLocation': gpsLocation,
      },
    );
    return response.data;
  }

  /// Créer un litige général
  Future<Map<String, dynamic>> createDispute({
    required String reservationId,
    required DisputeType type,
    required String description,
    List<String>? photos,
    Map<String, double>? gpsLocation,
  }) async {
    final response = await _dio.post(
      '/disputes',
      data: {
        'reservationId': reservationId,
        'type': type.value,
        'description': description,
        if (photos != null) 'photos': photos,
        if (gpsLocation != null) 'gpsLocation': gpsLocation,
      },
    );
    return response.data;
  }

  /// Obtenir mes litiges
  Future<List<Dispute>> getMyDisputes({
    DisputeStatus? status,
    DisputeType? type,
    int page = 1,
    int limit = 20,
  }) async {
    final queryParams = <String, dynamic>{
      'page': page,
      'limit': limit,
    };
    if (status != null) queryParams['status'] = status.value;
    if (type != null) queryParams['type'] = type.value;

    final response = await _dio.get(
      '/disputes/my-disputes',
      queryParameters: queryParams,
    );

    final List<dynamic> disputesJson = response.data['disputes'] ?? [];
    return disputesJson.map((json) => Dispute.fromJson(json)).toList();
  }

  /// Obtenir les détails d'un litige
  Future<Dispute> getDisputeDetails(String disputeId) async {
    final response = await _dio.get('/disputes/$disputeId');
    return Dispute.fromJson(response.data['dispute']);
  }

  /// Répondre à un litige (pour le défendeur)
  Future<Map<String, dynamic>> respondToDispute({
    required String disputeId,
    required String text,
    List<String>? photos,
  }) async {
    final response = await _dio.post(
      '/disputes/$disputeId/respond',
      data: {
        'text': text,
        if (photos != null) 'photos': photos,
      },
    );
    return response.data;
  }

  /// Ecrire a l'equipe dans son fil ; renvoie le fil a jour.
  Future<List<DisputeMessage>> sendMessage({
    required String disputeId,
    required String text,
  }) async {
    final response = await _dio.post(
      '/disputes/$disputeId/messages',
      data: {'text': text},
    );
    return DisputeMessage.listFrom(response.data['messages']);
  }

  /// Ajouter des preuves à un litige
  Future<Map<String, dynamic>> addEvidence({
    required String disputeId,
    List<String>? photos,
    List<Map<String, dynamic>>? documents,
    String? description,
  }) async {
    final response = await _dio.post(
      '/disputes/$disputeId/evidence',
      data: {
        if (photos != null) 'photos': photos,
        if (documents != null) 'documents': documents,
        if (description != null) 'description': description,
      },
    );
    return response.data;
  }

  /// Faire appel d'une décision
  Future<Map<String, dynamic>> appealDispute({
    required String disputeId,
    required String reason,
  }) async {
    final response = await _dio.post(
      '/disputes/$disputeId/appeal',
      data: {'reason': reason},
    );
    return response.data;
  }

  /// Confirmer la satisfaction du travail
  Future<Map<String, dynamic>> confirmSatisfaction({
    required String reservationId,
    required bool satisfied,
    String? comments,
  }) async {
    final response = await _dio.post(
      '/disputes/confirm-satisfaction/$reservationId',
      data: {
        'satisfied': satisfied,
        if (comments != null) 'comments': comments,
      },
    );
    return response.data;
  }

  /// Obtenir les types de litiges disponibles
  Future<List<Map<String, dynamic>>> getDisputeTypes() async {
    final response = await _dio.get('/disputes/types');
    final List<dynamic> types = response.data['types'] ?? [];
    return types.cast<Map<String, dynamic>>();
  }

  // ============== ADMIN ENDPOINTS ==============

  /// Obtenir tous les litiges (admin)
  Future<Map<String, dynamic>> getAllDisputes({
    DisputeStatus? status,
    DisputeType? type,
    String? priority,
    int page = 1,
    int limit = 20,
    String sort = '-createdAt',
  }) async {
    final queryParams = <String, dynamic>{
      'page': page,
      'limit': limit,
      'sort': sort,
    };
    if (status != null) queryParams['status'] = status.value;
    if (type != null) queryParams['type'] = type.value;
    if (priority != null) queryParams['priority'] = priority;

    final response = await _dio.get(
      '/disputes/admin/all',
      queryParameters: queryParams,
    );
    return response.data;
  }

  /// Obtenir les statistiques des litiges (admin)
  Future<Map<String, dynamic>> getDisputeStats() async {
    final response = await _dio.get('/disputes/admin/stats');
    return response.data['stats'];
  }

  /// Résoudre un litige (admin)
  Future<Map<String, dynamic>> resolveDispute({
    required String disputeId,
    required String decision,
    double? refundAmount,
    String? workerPenalty,
    String? clientPenalty,
    String? notes,
  }) async {
    final response = await _dio.post(
      '/disputes/$disputeId/resolve',
      data: {
        'decision': decision,
        if (refundAmount != null) 'refundAmount': refundAmount,
        if (workerPenalty != null) 'workerPenalty': workerPenalty,
        if (clientPenalty != null) 'clientPenalty': clientPenalty,
        if (notes != null) 'notes': notes,
      },
    );
    return response.data;
  }

  /// Ajouter une note admin
  Future<Map<String, dynamic>> addAdminNote({
    required String disputeId,
    required String note,
  }) async {
    final response = await _dio.post(
      '/disputes/$disputeId/admin-note',
      data: {'note': note},
    );
    return response.data;
  }

  /// Vérifier la qualité d'un travail (admin)
  Future<Map<String, dynamic>> verifyWorkQuality(String reservationId) async {
    final response = await _dio.post('/disputes/verify-quality/$reservationId');
    return response.data['verification'];
  }
}

/// Message a montrer au client apres un echec : celui du serveur s'il en a
/// donne un (ex. "Vous pourrez signaler l'absence 30 minutes apres..."),
/// sinon [fallback].
String disputeErrorMessage(Object error, String fallback) {
  if (error is DioException) {
    final data = error.response?.data;
    if (data is Map) {
      final message = data['message'];
      if (message is String && message.trim().isNotEmpty) return message;
      final errors = data['errors'];
      if (errors is List && errors.isNotEmpty && errors.first is Map) {
        final msg = (errors.first as Map)['msg'];
        if (msg is String && msg.isNotEmpty) return msg;
      }
    }
  }
  return fallback;
}
