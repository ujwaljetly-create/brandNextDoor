import 'package:cloud_functions/cloud_functions.dart';
import 'package:url_launcher/url_launcher.dart';

class SocialConnectionService {
  final FirebaseFunctions _functions =
      FirebaseFunctions.instanceFor(region: 'us-central1');

  Future<Map<String, dynamic>> loadAccounts() async {
    final result = await _functions.httpsCallable('getSocialAccounts').call();
    return Map<String, dynamic>.from(result.data as Map);
  }

  Future<void> startInstagramConnection() async {
    final result =
        await _functions.httpsCallable('startSocialConnection').call();
    final data = Map<String, dynamic>.from(result.data as Map);
    final url = Uri.tryParse(data['authorizationUrl'] as String? ?? '');
    if (url == null ||
        url.scheme != 'https' ||
        url.host != 'us-central1-brandnextdoor.cloudfunctions.net' ||
        url.path != '/socialOAuthCallback' ||
        url.hasPort ||
        url.userInfo.isNotEmpty ||
        url.hasFragment) {
      throw const SocialConnectionException('Unable to open Meta login. Please try again.');
    }
    if (!await launchUrl(url, mode: LaunchMode.externalApplication)) {
      throw const SocialConnectionException('Could not open your browser. Please try again.');
    }
  }

  Future<void> confirm(String attemptId, String accountId) async {
    await _functions.httpsCallable('confirmSocialConnection').call({
      'attemptId': attemptId,
      'accountId': accountId,
    });
  }

  Future<void> disconnect() async {
    await _functions.httpsCallable('disconnectSocialAccount').call();
  }

  static String userMessage(Object error) {
    if (error is SocialConnectionException) return error.message;
    if (error is FirebaseFunctionsException) {
      switch (error.code) {
        case 'unauthenticated':
          return 'Please sign in again.';
        case 'permission-denied':
          return 'This account is not eligible for the Social Studio pilot.';
        case 'resource-exhausted':
          return 'Please wait 30 seconds before trying again.';
        case 'failed-precondition':
          return 'This connection is not ready or has expired. Please start again.';
        case 'not-found':
        case 'unimplemented':
          return 'Social Studio account connections are not available yet.';
        case 'unavailable':
        case 'deadline-exceeded':
        case 'cancelled':
          return 'Unable to connect right now. Check your internet connection and try again.';
      }
    }
    // Do not render exception messages returned by dependencies or servers.
    return 'Something went wrong. Please try again.';
  }
}

class SocialConnectionException implements Exception {
  final String message;
  const SocialConnectionException(this.message);
}
