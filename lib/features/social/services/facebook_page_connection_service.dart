import 'package:cloud_functions/cloud_functions.dart';
import 'package:url_launcher/url_launcher.dart';
import 'social_connection_service.dart';

class FacebookPageConnectionService {
  final FirebaseFunctions _functions =
      FirebaseFunctions.instanceFor(region: 'us-central1');

  Future<Map<String, dynamic>> load() async {
    final result = await _functions.httpsCallable('getFacebookPageAccounts').call();
    return Map<String, dynamic>.from(result.data as Map);
  }

  Future<void> start() async {
    final result = await _functions.httpsCallable('startFacebookPageConnection').call();
    final data = Map<String, dynamic>.from(result.data as Map);
    final url = Uri.tryParse(data['authorizationUrl'] as String? ?? '');
    if (url == null ||
        url.scheme != 'https' ||
        url.host != 'us-central1-brandnextdoor.cloudfunctions.net' ||
        url.path != '/facebookPageOAuthCallback' ||
        url.hasPort ||
        url.userInfo.isNotEmpty ||
        url.hasFragment) {
      throw const SocialConnectionException('Unable to open Facebook login. Please try again.');
    }
    if (!await launchUrl(url, mode: LaunchMode.externalApplication)) {
      throw const SocialConnectionException('Could not open your browser. Please try again.');
    }
  }

  Future<void> confirm(String attemptId, String pageId) async {
    await _functions.httpsCallable('confirmFacebookPageConnection').call({
      'attemptId': attemptId,
      'accountId': pageId,
    });
  }

  Future<void> disconnect() async {
    await _functions.httpsCallable('disconnectFacebookPageAccount').call();
  }
}
