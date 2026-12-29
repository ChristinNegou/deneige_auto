import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../../core/constants/app_routes.dart';
import '../../../core/di/injection_container.dart';
import '../../../l10n/app_localizations.dart';
import '../../auth/presentation/bloc/auth_bloc.dart';
import '../../auth/presentation/bloc/auth_state.dart';
import '../../auth/domain/entities/user.dart';
import '../../snow_worker/data/datasources/worker_remote_datasource.dart';
import '../../snow_worker/domain/entities/worker_job.dart';
import '../../chat/presentation/bloc/chat_bloc.dart';
import '../../chat/presentation/pages/chat_screen.dart';
import '../../support/presentation/pages/my_support_requests_page.dart';
import '../data/models/notification_model.dart';
import '../domain/entities/notification.dart';
import '../../../core/theme/app_theme.dart';

/// Service de navigation basé sur les notifications
/// Implémente le deep-linking moderne comme les apps Uber, DoorDash, etc.
class NotificationNavigationService {
  static final NotificationNavigationService _instance =
      NotificationNavigationService._internal();
  factory NotificationNavigationService() => _instance;
  NotificationNavigationService._internal();

  final GlobalKey<NavigatorState> navigatorKey = GlobalKey<NavigatorState>();

  /// Notification reconstruite a partir des donnees d'une push (le serveur
  /// envoie type, reservationId, workerId, disputeId, plus titre et texte).
  static AppNotification notificationFromPush(Map<String, dynamic> data) {
    final disputeId = data['disputeId'];
    final supportRequestId = data['supportRequestId'];
    return NotificationModel.fromJson({
      '_id': data['notificationId'] ?? '',
      'userId': '',
      'type': data['type'] ?? 'systemNotification',
      'title': data['title'] ?? '',
      'message': data['body'] ?? '',
      'reservationId': data['reservationId'],
      'workerId': data['workerId'],
      if (disputeId != null || supportRequestId != null)
        'metadata': {
          if (disputeId != null) 'disputeId': disputeId,
          if (supportRequestId != null) 'supportRequestId': supportRequestId,
        },
    });
  }

  /// Ouvre l'ecran d'une notification push touchee.
  Future<void> openFromPush(BuildContext context, Map<String, dynamic> data) =>
      handleNotificationTap(context, notificationFromPush(data));

  /// Navigue vers l'écran approprié selon le type de notification
  Future<void> handleNotificationTap(
    BuildContext context,
    AppNotification notification,
  ) async {
    // Traitement spécial pour les notifications de chat
    if (notification.type == NotificationType.newMessage ||
        notification.type == NotificationType.workerMessage) {
      _navigateToChat(context, notification);
      return;
    }

    // Litiges (signalement, reponse, decision) : ouvrir le litige concerne
    final disputeId = notification.metadata?['disputeId'];
    if (disputeId is String && disputeId.isNotEmpty) {
      Navigator.of(context)
          .pushNamed(AppRoutes.disputeDetails, arguments: disputeId);
      return;
    }

    // Deneigeur : ses notifications liees a un travail ouvrent ce travail
    // (l'ecran reservation est celui du client et ne le trouverait pas)
    if (_isWorker(context) &&
        notification.type != NotificationType.urgentRequest &&
        (notification.reservationId ?? '').isNotEmpty) {
      await _openWorkerJob(context, notification);
      return;
    }

    // Reponse du support : la demande complete, avec toutes les reponses
    if (notification.metadata?['supportRequestId'] != null) {
      Navigator.of(context).push(
        MaterialPageRoute(builder: (_) => const MySupportRequestsPage()),
      );
      return;
    }

    // Traitement spécial pour les notifications système (support, etc.)
    if (notification.type == NotificationType.systemNotification) {
      _showNotificationDetails(context, notification);
      return;
    }

    final route = _getRouteForNotification(notification);
    final arguments = _getArgumentsForNotification(notification);

    if (route == null) return;

    // Vérifier si on a besoin d'un reservationId mais qu'il est null
    if (_routeRequiresReservationId(route) &&
        (notification.reservationId == null ||
            notification.reservationId!.isEmpty)) {
      // Fallback vers la liste des réservations
      Navigator.of(context).pushNamed(AppRoutes.reservations);
      return;
    }

    Navigator.of(context).pushNamed(route, arguments: arguments);
  }

  bool _isWorker(BuildContext context) {
    try {
      final state = context.read<AuthBloc>().state;
      return state is AuthAuthenticated &&
          state.user.role == UserRole.snowWorker;
    } catch (_) {
      return false;
    }
  }

  /// Ouvre le travail en cours concerne ; un travail termine ou annule
  /// n'est plus dans la liste : on affiche alors le texte de la notification.
  Future<void> _openWorkerJob(
      BuildContext context, AppNotification notification) async {
    WorkerJob? job;
    try {
      final jobs = await sl<WorkerRemoteDataSource>().getMyJobs();
      job = jobs.where((j) => j.id == notification.reservationId).firstOrNull;
    } catch (_) {
      job = null;
    }
    if (!context.mounted) return;
    if (job != null) {
      Navigator.of(context)
          .pushNamed(AppRoutes.workerJobDetails, arguments: job);
    } else {
      _showNotificationDetails(context, notification);
    }
  }

  /// Affiche les détails complets d'une notification système
  void _showNotificationDetails(
      BuildContext context, AppNotification notification) {
    final l10n = AppLocalizations.of(context)!;
    showDialog(
      context: context,
      builder: (dialogContext) => AlertDialog(
        shape: RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(16),
        ),
        title: Row(
          children: [
            Container(
              padding: const EdgeInsets.all(8),
              decoration: BoxDecoration(
                color: AppTheme.infoLight,
                borderRadius: BorderRadius.circular(8),
              ),
              child: Icon(
                Icons.support_agent,
                color: AppTheme.info,
                size: 24,
              ),
            ),
            const SizedBox(width: 12),
            Expanded(
              child: Text(
                notification.title,
                style: const TextStyle(fontSize: 18),
              ),
            ),
          ],
        ),
        content: SingleChildScrollView(
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.start,
            mainAxisSize: MainAxisSize.min,
            children: [
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(16),
                decoration: BoxDecoration(
                  color: AppTheme.surfaceContainer,
                  borderRadius: BorderRadius.circular(12),
                ),
                child: Text(
                  notification.message,
                  style: const TextStyle(
                    fontSize: 15,
                    height: 1.5,
                  ),
                ),
              ),
              const SizedBox(height: 16),
              Row(
                children: [
                  Icon(
                    Icons.access_time,
                    size: 14,
                    color: AppTheme.textSecondary,
                  ),
                  const SizedBox(width: 4),
                  Text(
                    notification.localizedTimeAgo(l10n),
                    style: TextStyle(
                      fontSize: 12,
                      color: AppTheme.textSecondary,
                    ),
                  ),
                ],
              ),
            ],
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(dialogContext),
            child: Text(l10n.common_close),
          ),
        ],
      ),
    );
  }

  /// Navigation vers le chat pour les notifications de message
  void _navigateToChat(BuildContext context, AppNotification notification) {
    if (notification.reservationId == null ||
        notification.reservationId!.isEmpty) {
      // Fallback vers les réservations si pas de reservationId
      Navigator.of(context).pushNamed(AppRoutes.reservations);
      return;
    }

    final l10n = AppLocalizations.of(context)!;
    final authState = context.read<AuthBloc>().state;
    if (authState is! AuthAuthenticated) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(l10n.notifAction_userNotAuthenticated),
          backgroundColor: AppTheme.error,
        ),
      );
      return;
    }

    // Extraire le nom de l'expéditeur depuis les metadata ou le message
    String otherUserName = l10n.notifAction_defaultUser;
    if (notification.metadata != null) {
      otherUserName = notification.metadata!['senderName'] as String? ??
          notification.metadata!['workerName'] as String? ??
          l10n.notifAction_defaultUser;
    }

    Navigator.of(context).push(
      MaterialPageRoute(
        builder: (_) => BlocProvider(
          create: (_) =>
              sl<ChatBloc>()..add(LoadMessages(notification.reservationId!)),
          child: ChatScreen(
            reservationId: notification.reservationId!,
            otherUserName: otherUserName,
            otherUserPhoto: null,
            currentUserId: authState.user.id,
          ),
        ),
      ),
    );
  }

  /// Vérifie si une route nécessite un reservationId
  bool _routeRequiresReservationId(String route) {
    return route == AppRoutes.reservationDetails;
  }

  /// Détermine la route selon le type de notification
  String? _getRouteForNotification(AppNotification notification) {
    switch (notification.type) {
      // Notifications liées aux réservations - vers les détails de la réservation
      case NotificationType.reservationAssigned:
      case NotificationType.workerEnRoute:
      case NotificationType.workStarted:
      case NotificationType.workCompleted:
      case NotificationType.searchingWorker:
        return notification.reservationId != null
            ? AppRoutes.reservationDetails
            : AppRoutes.reservations;

      // Notifications de paiement
      case NotificationType.paymentSuccess:
      case NotificationType.paymentFailed:
      case NotificationType.refundProcessed:
        return AppRoutes.payments;

      // Annulation
      case NotificationType.reservationCancelled:
        return AppRoutes.reservations;

      // Alertes météo - vers la page météo ou home
      case NotificationType.weatherAlert:
        return AppRoutes.weather;

      // Demandes urgentes (pour workers)
      case NotificationType.urgentRequest:
        return AppRoutes.jobsList;

      // Messages - géré directement par _navigateToChat
      case NotificationType.workerMessage:
      case NotificationType.newMessage:
        return null; // Navigation gérée par _navigateToChat

      // Pourboire et évaluation - vers les détails de la réservation
      case NotificationType.tipReceived:
      case NotificationType.rating:
        return notification.reservationId != null
            ? AppRoutes.reservationDetails
            : null;

      // Système
      case NotificationType.systemNotification:
        return null; // Reste sur la page actuelle
    }
  }

  /// Construit les arguments de navigation
  /// Retourne le reservationId directement car c'est ce qu'attend ReservationDetailsPage
  dynamic _getArgumentsForNotification(AppNotification notification) {
    // Pour les pages qui attendent un reservationId directement
    if (notification.reservationId != null) {
      final route = _getRouteForNotification(notification);
      if (route == AppRoutes.reservationDetails) {
        return notification.reservationId;
      }
    }

    // Pour les autres pages, pas d'arguments nécessaires
    return null;
  }

  /// Obtient le call-to-action approprié pour une notification
  NotificationAction? getActionForNotification(
      AppNotification notification, AppLocalizations l10n) {
    switch (notification.type) {
      case NotificationType.reservationAssigned:
        return NotificationAction(
          label: l10n.notifAction_viewDetails,
          icon: Icons.visibility,
          route: AppRoutes.reservationDetails,
        );

      case NotificationType.workerEnRoute:
        return NotificationAction(
          label: l10n.notifAction_trackReservation,
          icon: Icons.location_on,
          route: AppRoutes.reservationDetails,
          isHighlighted: true,
        );

      case NotificationType.workStarted:
        return NotificationAction(
          label: l10n.notifAction_viewProgress,
          icon: Icons.timer,
          route: AppRoutes.reservationDetails,
        );

      case NotificationType.workCompleted:
        return NotificationAction(
          label: l10n.notifAction_viewDetails,
          icon: Icons.check_circle,
          route: AppRoutes.reservationDetails,
          isHighlighted: true,
        );

      case NotificationType.paymentFailed:
        return NotificationAction(
          label: l10n.notifAction_managePayments,
          icon: Icons.payment,
          route: AppRoutes.payments,
          isHighlighted: true,
          isUrgent: true,
        );

      case NotificationType.paymentSuccess:
        return NotificationAction(
          label: l10n.notifAction_viewHistory,
          icon: Icons.receipt,
          route: AppRoutes.payments,
        );

      case NotificationType.refundProcessed:
        return NotificationAction(
          label: l10n.notifAction_viewDetails,
          icon: Icons.info,
          route: AppRoutes.payments,
        );

      case NotificationType.reservationCancelled:
        return NotificationAction(
          label: l10n.notifAction_newReservation,
          icon: Icons.add,
          route: AppRoutes.newReservation,
        );

      case NotificationType.weatherAlert:
        return NotificationAction(
          label: l10n.notifAction_bookNow,
          icon: Icons.ac_unit,
          route: AppRoutes.newReservation,
          isHighlighted: true,
        );

      case NotificationType.searchingWorker:
        return NotificationAction(
          label: l10n.notifAction_viewDetails,
          icon: Icons.person_search_rounded,
          route: AppRoutes.reservationDetails,
        );

      case NotificationType.urgentRequest:
        return NotificationAction(
          label: l10n.notifAction_viewJobs,
          icon: Icons.priority_high,
          route: AppRoutes.jobsList,
          isUrgent: true,
        );

      case NotificationType.workerMessage:
        return NotificationAction(
          label: l10n.notifAction_openChat,
          icon: Icons.chat_bubble_rounded,
          route: '', // Géré par _navigateToChat
          isHighlighted: true,
        );

      case NotificationType.newMessage:
        return NotificationAction(
          label: l10n.notifAction_reply,
          icon: Icons.chat_bubble_rounded,
          route: '', // Géré par _navigateToChat
          isHighlighted: true,
        );

      case NotificationType.tipReceived:
        return NotificationAction(
          label: l10n.notifAction_viewDetails,
          icon: Icons.attach_money_rounded,
          route: AppRoutes.reservationDetails,
          isHighlighted: true,
        );

      case NotificationType.rating:
        return NotificationAction(
          label: l10n.notifAction_viewRating,
          icon: Icons.star_rounded,
          route: AppRoutes.reservationDetails,
        );

      case NotificationType.systemNotification:
        return NotificationAction(
          label: l10n.notifAction_viewMessage,
          icon: Icons.visibility,
          route: '',
        );
    }
  }
}

/// Action associée à une notification (CTA)
class NotificationAction {
  final String label;
  final IconData icon;
  final String route;
  final bool isHighlighted;
  final bool isUrgent;

  const NotificationAction({
    required this.label,
    required this.icon,
    required this.route,
    this.isHighlighted = false,
    this.isUrgent = false,
  });
}
