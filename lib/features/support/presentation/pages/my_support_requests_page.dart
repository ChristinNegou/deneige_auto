import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../../../../core/di/injection_container.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../l10n/app_localizations.dart';
import '../../domain/entities/support_request.dart';
import '../../domain/repositories/support_repository.dart';
import 'package:deneige_auto/core/widgets/gradient_app_bar.dart';
import 'package:deneige_auto/core/widgets/illustration_scene.dart';

/// Demandes envoyees au support, avec leur statut et les reponses completes.
class MySupportRequestsPage extends StatefulWidget {
  const MySupportRequestsPage({super.key});

  @override
  State<MySupportRequestsPage> createState() => _MySupportRequestsPageState();
}

class _MySupportRequestsPageState extends State<MySupportRequestsPage> {
  late Future<List<SupportRequest>> _requests;

  @override
  void initState() {
    super.initState();
    _requests = _load();
  }

  Future<List<SupportRequest>> _load() async {
    final result = await sl<SupportRepository>().getMyRequests();
    return result.fold((failure) => throw failure.message, (list) => list);
  }

  Future<void> _refresh() async {
    final next = _load();
    setState(() => _requests = next);
    await next.catchError((_) => <SupportRequest>[]);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    return Scaffold(
      backgroundColor: AppTheme.background,
      appBar: GradientAppBar(
        title: l10n.support_myRequests,
        image: PromoImages.cardIndexDividers,
        colors: PromoGradients.teal,
      ),
      body: FutureBuilder<List<SupportRequest>>(
        future: _requests,
        builder: (context, snapshot) {
          if (snapshot.connectionState != ConnectionState.done) {
            return const Center(child: CircularProgressIndicator());
          }
          if (snapshot.hasError) {
            return _Message(
              text: snapshot.error.toString(),
              action: TextButton(
                onPressed: _refresh,
                child: Text(l10n.common_retry),
              ),
            );
          }
          final requests = snapshot.data ?? const [];
          if (requests.isEmpty) {
            return _Message(text: l10n.support_myRequestsEmpty);
          }
          return RefreshIndicator(
            onRefresh: _refresh,
            child: ListView.separated(
              padding: const EdgeInsets.all(16),
              itemCount: requests.length,
              separatorBuilder: (_, __) => const SizedBox(height: 12),
              itemBuilder: (context, i) => _RequestCard(request: requests[i]),
            ),
          );
        },
      ),
    );
  }
}

class _Message extends StatelessWidget {
  const _Message({required this.text, this.action});

  final String text;
  final Widget? action;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(32),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              text,
              textAlign: TextAlign.center,
              style:
                  AppTheme.bodyMedium.copyWith(color: AppTheme.textSecondary),
            ),
            if (action != null) ...[const SizedBox(height: 8), action!],
          ],
        ),
      ),
    );
  }
}

class _RequestCard extends StatelessWidget {
  const _RequestCard({required this.request});

  final SupportRequest request;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final locale = Localizations.localeOf(context).toString();
    final date = DateFormat.yMMMd(locale).add_Hm();

    return Container(
      padding: const EdgeInsets.all(16),
      decoration: BoxDecoration(
        color: AppTheme.surface,
        borderRadius: BorderRadius.circular(AppTheme.radiusMD),
        border: Border.all(color: AppTheme.border),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(
                child: Text(
                  request.subject.localizedLabel(l10n),
                  style: AppTheme.bodyMedium.copyWith(
                    fontWeight: FontWeight.w600,
                    color: AppTheme.textPrimary,
                  ),
                ),
              ),
              _StatusChip(status: request.status),
            ],
          ),
          if (request.createdAt != null) ...[
            const SizedBox(height: 2),
            Text(
              date.format(request.createdAt!),
              style: AppTheme.bodySmall.copyWith(color: AppTheme.textSecondary),
            ),
          ],
          const SizedBox(height: 10),
          Text(
            request.message,
            style: AppTheme.bodyMedium.copyWith(color: AppTheme.textPrimary),
          ),
          for (final response in request.responses) ...[
            const SizedBox(height: 12),
            Container(
              width: double.infinity,
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(
                color: AppTheme.background,
                borderRadius: BorderRadius.circular(AppTheme.radiusSM),
              ),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    response.sentAt != null
                        ? '${l10n.support_teamReply} · ${date.format(response.sentAt!)}'
                        : l10n.support_teamReply,
                    style: AppTheme.bodySmall.copyWith(
                      fontWeight: FontWeight.w600,
                      color: AppTheme.textSecondary,
                    ),
                  ),
                  const SizedBox(height: 4),
                  Text(
                    response.message,
                    style: AppTheme.bodyMedium
                        .copyWith(color: AppTheme.textPrimary),
                  ),
                ],
              ),
            ),
          ],
        ],
      ),
    );
  }
}

class _StatusChip extends StatelessWidget {
  const _StatusChip({required this.status});

  final SupportStatus status;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context)!;
    final color = switch (status) {
      SupportStatus.pending => AppTheme.textSecondary,
      SupportStatus.inProgress => AppTheme.info,
      SupportStatus.resolved => AppTheme.success,
      SupportStatus.closed => AppTheme.textSecondary,
    };
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3),
      decoration: BoxDecoration(
        color: color.withValues(alpha: 0.1),
        borderRadius: BorderRadius.circular(AppTheme.radiusSM),
      ),
      child: Text(
        status.localizedLabel(l10n),
        style: AppTheme.bodySmall
            .copyWith(color: color, fontWeight: FontWeight.w600),
      ),
    );
  }
}
