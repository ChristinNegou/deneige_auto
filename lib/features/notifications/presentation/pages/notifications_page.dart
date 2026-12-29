import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../core/widgets/app_illustration.dart';
import '../../../../core/widgets/grouped_list.dart';
import '../../../../l10n/app_localizations.dart';
import '../../domain/entities/notification.dart';
import '../../services/notification_navigation_service.dart';
import '../bloc/notification_bloc.dart';
import 'package:deneige_auto/core/widgets/gradient_app_bar.dart';
import 'package:deneige_auto/core/widgets/illustration_scene.dart';

class NotificationsPage extends StatelessWidget {
  const NotificationsPage({super.key});

  @override
  Widget build(BuildContext context) {
    return const NotificationsPageContent();
  }
}

final _navigationService = NotificationNavigationService();

/// Categories de la rangee de filtres.
enum _NotifFilter { all, unread, reservations, payments, messages, other }

class NotificationsPageContent extends StatefulWidget {
  const NotificationsPageContent({super.key});

  @override
  State<NotificationsPageContent> createState() =>
      _NotificationsPageContentState();
}

class _NotificationsPageContentState extends State<NotificationsPageContent> {
  _NotifFilter _filter = _NotifFilter.all;

  /// Groupes dont l'etat ouvert/ferme differe du defaut (seul le plus
  /// recent est ouvert par defaut).
  final Set<String> _toggled = {};

  static _NotifFilter _categoryOf(NotificationType type) {
    switch (type) {
      case NotificationType.reservationAssigned:
      case NotificationType.workerEnRoute:
      case NotificationType.workStarted:
      case NotificationType.workCompleted:
      case NotificationType.reservationCancelled:
      case NotificationType.searchingWorker:
      case NotificationType.urgentRequest:
        return _NotifFilter.reservations;
      case NotificationType.paymentSuccess:
      case NotificationType.paymentFailed:
      case NotificationType.refundProcessed:
      case NotificationType.tipReceived:
        return _NotifFilter.payments;
      case NotificationType.workerMessage:
      case NotificationType.newMessage:
        return _NotifFilter.messages;
      case NotificationType.weatherAlert:
      case NotificationType.rating:
      case NotificationType.systemNotification:
        return _NotifFilter.other;
    }
  }

  static bool _matches(_NotifFilter filter, AppNotification n) {
    switch (filter) {
      case _NotifFilter.all:
        return true;
      case _NotifFilter.unread:
        return !n.isRead;
      default:
        return _categoryOf(n.type) == filter;
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Scaffold(
      backgroundColor: AppTheme.background,
      appBar: _buildHeader(context),
      body: SafeArea(
        child: Column(
          children: [
            Expanded(
              child: BlocConsumer<NotificationBloc, NotificationState>(
                listener: (context, state) {
                  if (state.errorMessage != null) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content:
                            Text(_translateMessage(state.errorMessage!, l10n)),
                        backgroundColor: AppTheme.error,
                        behavior: SnackBarBehavior.floating,
                      ),
                    );
                  }
                  if (state.successMessage != null) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      SnackBar(
                        content: Text(
                            _translateMessage(state.successMessage!, l10n)),
                        backgroundColor: AppTheme.success,
                        behavior: SnackBarBehavior.floating,
                      ),
                    );
                  }
                },
                builder: (context, state) {
                  if (state.isLoading && state.notifications.isEmpty) {
                    return Center(
                      child: CircularProgressIndicator(color: AppTheme.primary),
                    );
                  }

                  if (state.notifications.isEmpty) {
                    return _buildEmptyState(l10n);
                  }

                  return RefreshIndicator(
                    onRefresh: () async {
                      context
                          .read<NotificationBloc>()
                          .add(RefreshNotifications());
                    },
                    color: AppTheme.primary,
                    child: _buildList(context, l10n, state.notifications),
                  );
                },
              ),
            ),
          ],
        ),
      ),
    );
  }

  PreferredSizeWidget _buildHeader(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return GradientAppBar(
      title: l10n.notifications_title,
      image: PromoImages.bell,
      colors: PromoGradients.violet,
      actions: [
        BlocBuilder<NotificationBloc, NotificationState>(
          builder: (context, state) {
            if (state.unreadCount == 0) return const SizedBox.shrink();
            return TextButton.icon(
              onPressed: () {
                context
                    .read<NotificationBloc>()
                    .add(MarkAllNotificationsAsRead());
              },
              icon: const Icon(Icons.done_all_rounded, size: 18),
              label: Text(l10n.notifications_readAll),
            );
          },
        ),
      ],
    );
  }

  Widget _buildEmptyState(AppLocalizations l10n) {
    return EmptyStateWidget(
      illustrationType: IllustrationType.emptyNotifications,
      title: l10n.notifications_empty,
      subtitle: l10n.notifications_emptySubtitle,
    );
  }

  /// Filtres par categorie, puis les notifications rangees par periode :
  /// la plus recente ouverte, les autres repliees.
  Widget _buildList(
      BuildContext context, AppLocalizations l10n, List<AppNotification> all) {
    int countOf(_NotifFilter f) => all.where((n) => _matches(f, n)).length;
    final labels = {
      _NotifFilter.all: (l10n.notifications_filterAll, null),
      _NotifFilter.unread: (
        l10n.notifications_filterUnread,
        Icons.mark_email_unread_outlined
      ),
      _NotifFilter.reservations: (
        l10n.notifications_catReservations,
        Icons.event_note_rounded
      ),
      _NotifFilter.payments: (
        l10n.notifications_catPayments,
        Icons.credit_card_rounded
      ),
      _NotifFilter.messages: (
        l10n.notifications_catMessages,
        Icons.chat_bubble_outline_rounded
      ),
      _NotifFilter.other: (l10n.notifications_catOther, Icons.more_horiz),
    };
    // Une categorie vide n'est pas proposee (sauf la categorie choisie)
    final options = [
      for (final f in _NotifFilter.values)
        if (f == _NotifFilter.all || f == _filter || countOf(f) > 0)
          FilterOption(f, labels[f]!.$1,
              icon: labels[f]!.$2, count: countOf(f)),
    ];

    final visible = all.where((n) => _matches(_filter, n)).toList();
    final groups =
        groupByPeriod<AppNotification>(context, visible, (n) => n.createdAt);

    return ListView(
      padding: const EdgeInsets.only(bottom: 24),
      children: [
        FilterChipsBar<_NotifFilter>(
          options: options,
          selected: _filter,
          onSelected: (f) => setState(() {
            _filter = f;
            _toggled.clear();
          }),
        ),
        const SizedBox(height: 4),
        if (groups.isEmpty)
          Padding(
            padding: const EdgeInsets.fromLTRB(24, 48, 24, 0),
            child: Text(
              l10n.notifications_emptyFilter,
              textAlign: TextAlign.center,
              style:
                  AppTheme.bodyMedium.copyWith(color: AppTheme.textSecondary),
            ),
          ),
        for (var i = 0; i < groups.length; i++)
          Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: CollapsibleSection(
              key: ValueKey(groups[i].id),
              title: groups[i].label,
              count: groups[i].items.length,
              highlight: groups[i].items.where((n) => !n.isRead).length,
              expanded: (i == 0) != _toggled.contains(groups[i].id),
              onToggle: () => setState(() {
                if (!_toggled.remove(groups[i].id)) {
                  _toggled.add(groups[i].id);
                }
              }),
              child: _buildGroup(context, groups[i].items),
            ),
          ),
      ],
    );
  }

  /// Un bloc blanc par groupe, les notifications separees par un filet.
  Widget _buildGroup(
      BuildContext context, List<AppNotification> notifications) {
    return GlassCard(
      padding: EdgeInsets.zero,
      child: ClipRRect(
        borderRadius: BorderRadius.circular(AppTheme.radiusLG),
        child: Column(
          children: [
            for (var i = 0; i < notifications.length; i++) ...[
              if (i > 0) const Divider(height: 1, indent: 66),
              _buildNotificationCard(context, notifications[i]),
            ],
          ],
        ),
      ),
    );
  }

  Widget _buildNotificationCard(
      BuildContext context, AppNotification notification) {
    final l10n = AppLocalizations.of(context)!;
    final action =
        _navigationService.getActionForNotification(notification, l10n);
    final color = _getNotificationColor(notification.type);

    return Dismissible(
      key: Key(notification.id),
      direction: DismissDirection.endToStart,
      onDismissed: (_) {
        context
            .read<NotificationBloc>()
            .add(DeleteNotification(notification.id));
      },
      background: Container(
        alignment: Alignment.centerRight,
        padding: const EdgeInsets.only(right: 20),
        color: AppTheme.error,
        child: Icon(Icons.delete_outline_rounded, color: AppTheme.onPrimary),
      ),
      child: InkWell(
        onTap: () {
          if (!notification.isRead) {
            context
                .read<NotificationBloc>()
                .add(MarkNotificationAsRead(notification.id));
          }
          _navigationService.handleNotificationTap(context, notification);
        },
        child: Padding(
          padding: const EdgeInsets.fromLTRB(14, 14, 14, 12),
          child: Row(
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              Container(
                width: 38,
                height: 38,
                decoration: BoxDecoration(
                  color: color.withValues(alpha: 0.12),
                  shape: BoxShape.circle,
                ),
                child: Icon(
                  _getNotificationIcon(notification.type),
                  color: color,
                  size: 19,
                ),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Row(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Expanded(
                          child: Text(
                            notification.title,
                            style: AppTheme.labelLarge.copyWith(
                              fontWeight: notification.isRead
                                  ? FontWeight.w600
                                  : FontWeight.w800,
                            ),
                          ),
                        ),
                        const SizedBox(width: 8),
                        Text(
                          notification.localizedTimeAgo(l10n),
                          style: AppTheme.labelSmall,
                        ),
                        if (!notification.isRead) ...[
                          const SizedBox(width: 6),
                          Padding(
                            padding: const EdgeInsets.only(top: 4),
                            child: Container(
                              width: 8,
                              height: 8,
                              decoration: BoxDecoration(
                                color: AppTheme.accent,
                                shape: BoxShape.circle,
                              ),
                            ),
                          ),
                        ],
                      ],
                    ),
                    const SizedBox(height: 3),
                    Text(
                      notification.message,
                      style: AppTheme.bodySmall,
                      maxLines: 2,
                      overflow: TextOverflow.ellipsis,
                    ),
                    if (notification.isUrgent) ...[
                      const SizedBox(height: 8),
                      StatusBadge(
                        label: l10n.notif_urgent,
                        color: AppTheme.error,
                        small: true,
                      ),
                    ],
                    if (action != null && !notification.isRead) ...[
                      const SizedBox(height: 6),
                      TextButton.icon(
                        onPressed: () {
                          context
                              .read<NotificationBloc>()
                              .add(MarkNotificationAsRead(notification.id));
                          _navigationService.handleNotificationTap(
                              context, notification);
                        },
                        style: TextButton.styleFrom(
                          foregroundColor: action.isUrgent
                              ? AppTheme.error
                              : AppTheme.primary2,
                          padding: EdgeInsets.zero,
                          minimumSize: const Size(0, 32),
                          tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                        ),
                        icon: Icon(action.icon, size: 16),
                        label: Text(action.label),
                      ),
                    ],
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }

  IconData _getNotificationIcon(NotificationType type) {
    switch (type) {
      case NotificationType.reservationAssigned:
        return Icons.person_add_rounded;
      case NotificationType.workerEnRoute:
        return Icons.directions_car_rounded;
      case NotificationType.workStarted:
        return Icons.construction_rounded;
      case NotificationType.workCompleted:
        return Icons.check_circle_rounded;
      case NotificationType.reservationCancelled:
        return Icons.cancel_rounded;
      case NotificationType.paymentSuccess:
        return Icons.payment_rounded;
      case NotificationType.paymentFailed:
        return Icons.error_rounded;
      case NotificationType.refundProcessed:
        return Icons.money_off_rounded;
      case NotificationType.weatherAlert:
        return Icons.wb_cloudy_rounded;
      case NotificationType.urgentRequest:
        return Icons.priority_high_rounded;
      case NotificationType.searchingWorker:
        return Icons.person_search_rounded;
      case NotificationType.workerMessage:
        return Icons.message_rounded;
      case NotificationType.newMessage:
        return Icons.chat_bubble_rounded;
      case NotificationType.tipReceived:
        return Icons.attach_money_rounded;
      case NotificationType.rating:
        return Icons.star_rounded;
      case NotificationType.systemNotification:
        return Icons.info_rounded;
    }
  }

  Color _getNotificationColor(NotificationType type) {
    switch (type) {
      case NotificationType.workCompleted:
      case NotificationType.paymentSuccess:
      case NotificationType.tipReceived:
        return AppTheme.success;
      case NotificationType.reservationCancelled:
      case NotificationType.paymentFailed:
      case NotificationType.urgentRequest:
        return AppTheme.error;
      case NotificationType.weatherAlert:
        return AppTheme.info;
      case NotificationType.rating:
        return AppTheme.warning;
      case NotificationType.workerEnRoute:
      case NotificationType.workStarted:
        return AppTheme.statusInProgress;
      default:
        return AppTheme.primary;
    }
  }

  String _translateMessage(String key, AppLocalizations l10n) {
    // Handle parameterized keys (format: 'key:value')
    if (key.startsWith('notif_deletedCount:')) {
      final count = int.tryParse(key.split(':')[1]) ?? 0;
      return l10n.notif_deletedCount(count);
    }
    if (key.startsWith('notif_autoDeleteEnabled:')) {
      final seconds = int.tryParse(key.split(':')[1]) ?? 3;
      return l10n.notif_autoDeleteEnabled(seconds);
    }

    // Simple keys
    switch (key) {
      case 'notif_allMarkedRead':
        return l10n.notif_allMarkedRead;
      case 'notif_allDeleted':
        return l10n.notif_allDeleted;
      case 'notif_noReadToDelete':
        return l10n.notif_noReadToDelete;
      case 'notif_someNotDeleted':
        return l10n.notif_someNotDeleted;
      case 'notif_autoDeleteDisabled':
        return l10n.notif_autoDeleteDisabled;
      case 'notif_errorLoading':
        return l10n.notif_errorLoading;
      case 'notif_errorRefreshing':
        return l10n.notif_errorRefreshing;
      case 'notif_errorLoadingNotifications':
        return l10n.notif_errorLoadingNotifications;
      case 'notif_errorCountingUnread':
        return l10n.notif_errorCountingUnread;
      case 'notif_errorMarkingRead':
        return l10n.notif_errorMarkingRead;
      case 'notif_errorMarkingAllRead':
        return l10n.notif_errorMarkingAllRead;
      case 'notif_errorDeleting':
        return l10n.notif_errorDeleting;
      case 'notif_errorDeletingAll':
        return l10n.notif_errorDeletingAll;
      case 'notif_connectionTimeout':
        return l10n.notif_connectionTimeout;
      case 'notif_cannotConnect':
        return l10n.notif_cannotConnect;
      case 'notif_serverError':
        return l10n.notif_serverError;
      default:
        return key;
    }
  }
}
