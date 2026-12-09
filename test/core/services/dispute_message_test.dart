import 'package:flutter_test/flutter_test.dart';
import 'package:deneige_auto/core/services/dispute_service.dart';

void main() {
  test('parses the team thread and allows writing only while open', () {
    final open = Dispute.fromJson({
      '_id': 'd1',
      'type': 'quality_issue',
      'status': 'under_review',
      'reservation': 'r1',
      'createdAt': '2026-12-08T10:00:00Z',
      'messages': [
        {
          '_id': 'm1',
          'authorRole': 'admin',
          'text': 'Pouvez-vous envoyer une photo ?',
          'createdAt': '2026-12-08T11:00:00Z',
        },
        {
          '_id': 'm2',
          'authorRole': 'worker',
          'text': 'Voici ma version.',
          'createdAt': '2026-12-08T12:00:00Z',
        },
      ],
    });
    expect(open.messages, hasLength(2));
    expect(open.messages.first.fromTeam, true);
    expect(open.messages.last.fromTeam, false);
    expect(open.canMessageTeam, true);

    final closed = Dispute.fromJson({
      '_id': 'd2',
      'type': 'damage',
      'status': 'resolved',
      'reservation': 'r1',
      'createdAt': '2026-12-08T10:00:00Z',
    });
    expect(closed.messages, isEmpty);
    expect(closed.canMessageTeam, false);
  });
}
