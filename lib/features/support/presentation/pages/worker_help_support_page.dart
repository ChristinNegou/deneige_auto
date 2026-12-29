import 'package:flutter/material.dart';
import 'package:flutter_bloc/flutter_bloc.dart';
import '../../../../core/theme/app_theme.dart';
import '../../../../l10n/app_localizations.dart';
import '../../../../core/di/injection_container.dart';
import '../../data/worker_faq_data.dart';
import '../../domain/entities/faq_item.dart';
import '../../domain/entities/support_request.dart';
import '../bloc/support_bloc.dart';
import 'my_support_requests_page.dart';
import 'package:deneige_auto/core/widgets/gradient_app_bar.dart';
import 'package:deneige_auto/core/widgets/illustration_scene.dart';

class WorkerHelpSupportPage extends StatefulWidget {
  const WorkerHelpSupportPage({super.key});

  @override
  State<WorkerHelpSupportPage> createState() => _WorkerHelpSupportPageState();
}

class _WorkerHelpSupportPageState extends State<WorkerHelpSupportPage>
    with SingleTickerProviderStateMixin {
  late TabController _tabController;

  @override
  void initState() {
    super.initState();
    _tabController = TabController(length: 2, vsync: this);
  }

  @override
  void dispose() {
    _tabController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return BlocProvider(
      create: (context) => sl<SupportBloc>(),
      child: Scaffold(
        backgroundColor: AppTheme.background,
        appBar: GradientAppBar(
          title: AppLocalizations.of(context)!.support_helpAndSupport,
          image: PromoImages.hammerAndWrench,
          colors: PromoGradients.ember,
          actions: [
            Container(
              margin: const EdgeInsets.only(right: 16),
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
              decoration: BoxDecoration(
                color: AppTheme.warning.withValues(alpha: 0.1),
                borderRadius: BorderRadius.circular(AppTheme.radiusFull),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.ac_unit, size: 14, color: AppTheme.warning),
                  const SizedBox(width: 4),
                  Text(
                    AppLocalizations.of(context)!.support_workerBadge,
                    style: TextStyle(
                      fontSize: 11,
                      fontWeight: FontWeight.w600,
                      color: AppTheme.warning,
                    ),
                  ),
                ],
              ),
            ),
          ],
          bottom: TabBar(
            controller: _tabController,
            indicatorColor: AppTheme.primary,
            labelColor: AppTheme.textPrimary,
            unselectedLabelColor: AppTheme.textTertiary,
            tabs: [
              Tab(
                  text: AppLocalizations.of(context)!.support_faqTab,
                  icon: const Icon(Icons.help_outline)),
              Tab(
                  text: AppLocalizations.of(context)!.support_contactTab,
                  icon: const Icon(Icons.mail_outline)),
            ],
          ),
        ),
        body: TabBarView(
          controller: _tabController,
          children: const [
            _WorkerFaqTab(),
            _WorkerContactTab(),
          ],
        ),
      ),
    );
  }
}

class _WorkerFaqTab extends StatefulWidget {
  const _WorkerFaqTab();

  @override
  State<_WorkerFaqTab> createState() => _WorkerFaqTabState();
}

class _WorkerFaqTabState extends State<_WorkerFaqTab> {
  FaqCategory? _selectedCategory;

  @override
  Widget build(BuildContext context) {
    final faqItems = _selectedCategory != null
        ? WorkerFaqData.getLocalizedByCategory(
            AppLocalizations.of(context)!, _selectedCategory!)
        : WorkerFaqData.getLocalizedFaqItems(AppLocalizations.of(context)!);

    return Column(
      children: [
        // Category filter
        Container(
          height: 50,
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: ListView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.symmetric(horizontal: 16),
            children: [
              _buildCategoryChip(
                  null, AppLocalizations.of(context)!.support_all),
              _buildCategoryChip(FaqCategory.general,
                  AppLocalizations.of(context)!.support_workerGeneral),
              _buildCategoryChip(FaqCategory.reservations,
                  AppLocalizations.of(context)!.support_workerJobs),
              _buildCategoryChip(FaqCategory.payments,
                  AppLocalizations.of(context)!.support_workerPayments),
              _buildCategoryChip(FaqCategory.account,
                  AppLocalizations.of(context)!.support_workerAccount),
            ],
          ),
        ),
        // FAQ list
        Expanded(
          child: ListView.builder(
            padding: const EdgeInsets.all(16),
            itemCount: faqItems.length,
            itemBuilder: (context, index) {
              final item = faqItems[index];
              return _WorkerFaqItemCard(item: item);
            },
          ),
        ),
      ],
    );
  }

  Widget _buildCategoryChip(FaqCategory? category, String label) {
    final isSelected = _selectedCategory == category;
    return Padding(
      padding: const EdgeInsets.only(right: 8),
      child: FilterChip(
        label: Text(label),
        selected: isSelected,
        onSelected: (selected) {
          setState(() {
            _selectedCategory = selected ? category : null;
          });
        },
        backgroundColor: AppTheme.surfaceContainer,
        selectedColor: AppTheme.warning.withValues(alpha: 0.2),
        labelStyle: TextStyle(
          color: isSelected ? AppTheme.warning : AppTheme.textSecondary,
          fontWeight: isSelected ? FontWeight.w600 : FontWeight.normal,
        ),
        side: BorderSide(
          color: isSelected ? AppTheme.warning : AppTheme.border,
        ),
      ),
    );
  }
}

class _WorkerFaqItemCard extends StatelessWidget {
  final FaqItem item;

  const _WorkerFaqItemCard({required this.item});

  @override
  Widget build(BuildContext context) {
    return Card(
      color: AppTheme.surface,
      margin: const EdgeInsets.only(bottom: 8),
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(12),
        side: BorderSide(color: AppTheme.border),
      ),
      child: ExpansionTile(
        tilePadding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
        childrenPadding:
            const EdgeInsets.symmetric(horizontal: 16, vertical: 12),
        title: Text(
          item.question,
          style: TextStyle(
            color: AppTheme.textPrimary,
            fontWeight: FontWeight.w500,
            fontSize: 14,
          ),
        ),
        iconColor: AppTheme.textSecondary,
        collapsedIconColor: AppTheme.textTertiary,
        children: [
          Text(
            item.answer,
            style: TextStyle(
              color: AppTheme.textSecondary,
              fontSize: 14,
              height: 1.5,
            ),
          ),
        ],
      ),
    );
  }
}

class _WorkerContactTab extends StatefulWidget {
  const _WorkerContactTab();

  @override
  State<_WorkerContactTab> createState() => _WorkerContactTabState();
}

class _WorkerContactTabState extends State<_WorkerContactTab> {
  final _formKey = GlobalKey<FormState>();
  final _messageController = TextEditingController();
  SupportSubject _selectedSubject = SupportSubject.question;

  @override
  void dispose() {
    _messageController.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    return BlocConsumer<SupportBloc, SupportState>(
      listener: (context, state) {
        if (state.errorMessage != null) {
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(state.errorMessage!),
              backgroundColor: AppTheme.error,
            ),
          );
          context.read<SupportBloc>().add(ClearSupportMessages());
        }

        if (state.isSubmitted) {
          _messageController.clear();
          setState(() {
            _selectedSubject = SupportSubject.question;
          });
          ScaffoldMessenger.of(context).showSnackBar(
            SnackBar(
              content: Text(AppLocalizations.of(context)!.support_messageSent),
              backgroundColor: AppTheme.success,
            ),
          );
          context.read<SupportBloc>().add(ResetSupportForm());
        }
      },
      builder: (context, state) {
        return SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Form(
            key: _formKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                // Header
                Container(
                  padding: const EdgeInsets.all(16),
                  decoration: BoxDecoration(
                    color: AppTheme.warning.withValues(alpha: 0.1),
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(
                      color: AppTheme.warning.withValues(alpha: 0.3),
                    ),
                  ),
                  child: Row(
                    children: [
                      Icon(
                        Icons.support_agent,
                        color: AppTheme.warning,
                        size: 32,
                      ),
                      const SizedBox(width: 12),
                      Expanded(
                        child: Column(
                          crossAxisAlignment: CrossAxisAlignment.start,
                          children: [
                            Text(
                              AppLocalizations.of(context)!
                                  .support_workerSupport,
                              style: TextStyle(
                                color: AppTheme.textPrimary,
                                fontWeight: FontWeight.bold,
                                fontSize: 16,
                              ),
                            ),
                            Text(
                              AppLocalizations.of(context)!
                                  .support_workerTeamResponse,
                              style: TextStyle(
                                color: AppTheme.textSecondary,
                                fontSize: 13,
                              ),
                            ),
                          ],
                        ),
                      ),
                    ],
                  ),
                ),

                const SizedBox(height: 24),

                // Subject dropdown
                Text(
                  AppLocalizations.of(context)!.support_subject,
                  style: TextStyle(
                    color: AppTheme.textPrimary,
                    fontWeight: FontWeight.w600,
                    fontSize: 14,
                  ),
                ),
                const SizedBox(height: 8),
                Container(
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  decoration: BoxDecoration(
                    color: AppTheme.surfaceContainer,
                    borderRadius: BorderRadius.circular(12),
                    border: Border.all(color: AppTheme.border),
                  ),
                  child: DropdownButtonHideUnderline(
                    child: DropdownButton<SupportSubject>(
                      value: _selectedSubject,
                      isExpanded: true,
                      dropdownColor: AppTheme.surfaceElevated,
                      items: SupportSubject.values.map((subject) {
                        return DropdownMenuItem(
                          value: subject,
                          child: Text(
                            _getWorkerSubjectLabel(subject),
                            style: TextStyle(color: AppTheme.textPrimary),
                          ),
                        );
                      }).toList(),
                      onChanged: (value) {
                        if (value != null) {
                          setState(() {
                            _selectedSubject = value;
                          });
                        }
                      },
                    ),
                  ),
                ),

                const SizedBox(height: 20),

                // Message field
                Text(
                  AppLocalizations.of(context)!.support_message,
                  style: TextStyle(
                    color: AppTheme.textPrimary,
                    fontWeight: FontWeight.w600,
                    fontSize: 14,
                  ),
                ),
                const SizedBox(height: 8),
                TextFormField(
                  controller: _messageController,
                  maxLines: 6,
                  maxLength: 2000,
                  style: TextStyle(color: AppTheme.textPrimary),
                  decoration: InputDecoration(
                    hintText: AppLocalizations.of(context)!.support_messageHint,
                    hintStyle: TextStyle(color: AppTheme.textTertiary),
                    filled: true,
                    fillColor: AppTheme.surfaceContainer,
                    border: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(12),
                      borderSide: BorderSide(color: AppTheme.border),
                    ),
                    enabledBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(12),
                      borderSide: BorderSide(color: AppTheme.border),
                    ),
                    focusedBorder: OutlineInputBorder(
                      borderRadius: BorderRadius.circular(12),
                      borderSide: BorderSide(color: AppTheme.warning),
                    ),
                    counterStyle: TextStyle(color: AppTheme.textTertiary),
                  ),
                  validator: (value) {
                    if (value == null || value.trim().isEmpty) {
                      return AppLocalizations.of(context)!
                          .support_messageRequired;
                    }
                    if (value.trim().length < 10) {
                      return AppLocalizations.of(context)!
                          .support_messageMinLength;
                    }
                    return null;
                  },
                ),

                const SizedBox(height: 24),

                // Submit button
                SizedBox(
                  width: double.infinity,
                  child: ElevatedButton(
                    onPressed: state.isSubmitting
                        ? null
                        : () {
                            final formState = _formKey.currentState;
                            if (formState != null && formState.validate()) {
                              context.read<SupportBloc>().add(
                                    SubmitSupportRequest(
                                      subject: _selectedSubject,
                                      message: _messageController.text.trim(),
                                    ),
                                  );
                            }
                          },
                    style: ElevatedButton.styleFrom(
                      backgroundColor: AppTheme.primary,
                      foregroundColor: AppTheme.onPrimary,
                      padding: const EdgeInsets.symmetric(vertical: 16),
                      shape: RoundedRectangleBorder(
                        borderRadius: BorderRadius.circular(12),
                      ),
                    ),
                    child: state.isSubmitting
                        ? SizedBox(
                            width: 24,
                            height: 24,
                            child: CircularProgressIndicator(
                              strokeWidth: 2,
                              color: AppTheme.onPrimary,
                            ),
                          )
                        : Row(
                            mainAxisAlignment: MainAxisAlignment.center,
                            children: [
                              const Icon(Icons.send),
                              const SizedBox(width: 8),
                              Text(
                                AppLocalizations.of(context)!.support_send,
                                style: const TextStyle(
                                  fontSize: 16,
                                  fontWeight: FontWeight.w600,
                                ),
                              ),
                            ],
                          ),
                  ),
                ),

                const SizedBox(height: 16),

                // Demandes deja envoyees et reponses du support
                Center(
                  child: TextButton.icon(
                    onPressed: () => Navigator.of(context).push(
                      MaterialPageRoute(
                          builder: (_) => const MySupportRequestsPage()),
                    ),
                    icon: const Icon(Icons.history, size: 18),
                    label:
                        Text(AppLocalizations.of(context)!.support_myRequests),
                  ),
                ),

                const SizedBox(height: 16),

                // Alternative contact info
                Center(
                  child: Column(
                    children: [
                      Text(
                        AppLocalizations.of(context)!.support_contactDirectly,
                        style: TextStyle(
                          color: AppTheme.textTertiary,
                          fontSize: 13,
                        ),
                      ),
                      const SizedBox(height: 8),
                      Text(
                        'support-deneigeurs@deneige-auto.ca',
                        style: TextStyle(
                          color: AppTheme.warning,
                          fontSize: 14,
                          fontWeight: FontWeight.w500,
                        ),
                      ),
                    ],
                  ),
                ),
              ],
            ),
          ),
        );
      },
    );
  }

  String _getWorkerSubjectLabel(SupportSubject subject) {
    switch (subject) {
      case SupportSubject.bug:
        return AppLocalizations.of(context)!.support_workerSubjectBug;
      case SupportSubject.question:
        return AppLocalizations.of(context)!.support_workerSubjectQuestion;
      case SupportSubject.suggestion:
        return AppLocalizations.of(context)!.support_workerSubjectSuggestion;
      case SupportSubject.other:
        return AppLocalizations.of(context)!.support_workerSubjectOther;
    }
  }
}
