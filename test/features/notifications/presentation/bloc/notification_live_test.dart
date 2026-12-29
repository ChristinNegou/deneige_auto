import 'dart:async';

import 'package:dartz/dartz.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mocktail/mocktail.dart';
import 'package:deneige_auto/features/notifications/presentation/bloc/notification_bloc.dart';

import '../../../../mocks/mock_usecases.dart';
import '../../../../fixtures/notification_fixtures.dart';

void main() {
  test('reloads notifications when the server pushes one live', () async {
    final getNotifications = MockGetNotificationsUseCase();
    final getUnreadCount = MockGetUnreadCountUseCase();
    final live = StreamController<Map<String, dynamic>>.broadcast();
    when(() => getNotifications())
        .thenAnswer((_) async => Right(NotificationFixtures.createList(2)));
    when(() => getUnreadCount()).thenAnswer((_) async => const Right(1));

    final bloc = NotificationBloc(
      getNotifications: getNotifications,
      getUnreadCount: getUnreadCount,
      markAsRead: MockMarkAsReadUseCase(),
      markAllAsRead: MockMarkAllAsReadUseCase(),
      deleteNotification: MockDeleteNotificationUseCase(),
      clearAllNotifications: MockClearAllNotificationsUseCase(),
      liveNotifications: live.stream,
    );

    live.add({'type': 'dispute', 'title': 'Nouveau litige'});
    await Future<void>.delayed(const Duration(milliseconds: 50));

    verify(() => getNotifications()).called(1);
    expect(bloc.state.unreadCount, 1);

    await bloc.close();
    await live.close();
  });
}
