-- Executed once, inside the private sample tenant's provisioning transaction.
DO $sample$
DECLARE
  operator_id uuid := (SELECT id FROM users WHERE email = 'operator@northstar.example');
  group_id uuid;
  service_id uuid;
  owner_id uuid;
  category uuid;
  item uuid;
  schedule uuid;
  apps uuid[] := '{}';
  members uuid[] := ARRAY[operator_id];
  app_names text[] := ARRAY['Checkout API','Identity gateway','Customer portal','Analytics pipeline',
    'Billing service','Search index','Payments gateway','Employee directory'];
  scores int[] := ARRAY[72,96,98,48,92,84,97,94];
  titles text[] := ARRAY['Elevated latency on payment authorization','SSO sessions expire during handoff',
    'Customer portal is returning stale order history','Delayed warehouse refresh for daily reporting',
    'Invoice export jobs are backing up','Search indexing is lagging behind updates',
    'Retry volume above threshold on settlement queue','Directory sync missed a team change'];
  stamp timestamptz;
  state text;
  n int;
  idx int;
BEGIN
  INSERT INTO groups(name,description) VALUES ('Platform Operations','Service reliability and response') RETURNING id INTO group_id;
  FOREACH state IN ARRAY ARRAY['Maya Patel','Jordan Lee','Sam Rivera'] LOOP
    INSERT INTO users(email,name,status,auth_provider) VALUES
      (replace(lower(state),' ','.') || '@northstar.example',state,'active','sso') RETURNING id INTO owner_id;
    members := array_append(members,owner_id);
  END LOOP;
  FOREACH owner_id IN ARRAY members LOOP
    INSERT INTO group_members(group_id,user_id) VALUES (group_id,owner_id);
  END LOOP;
  FOR i IN 1..array_length(app_names,1) LOOP
    INSERT INTO applications(app_id,name,tier,owner_user_id,owner_group_id,health_score,health_score_updated_at,description)
      VALUES(next_id('application'),app_names[i],CASE WHEN i IN (1,2,7) THEN 'P1' ELSE 'P2' END,
        members[1+(i%4)],group_id,scores[i],now(), 'Production service owned by Platform Operations.')
      RETURNING id INTO service_id;
    apps := array_append(apps,service_id);
    INSERT INTO app_health_scores(application_id,overall_score,tier) VALUES(service_id,scores[i],CASE WHEN i IN (1,2,7) THEN 'P1' ELSE 'P2' END);
  END LOOP;
  n := 0;
  FOR d IN REVERSE 20..0 LOOP
    FOR j IN 1..(1+(d*7%5)) LOOP
      n := n+1;
      idx := 1 + ((n-1)%8);
      stamp := now() - make_interval(days=>d,mins=>(j*29));
      state := CASE WHEN d>7 OR n%3=0 AND d>0 THEN 'resolved' WHEN n%4=0 THEN 'assigned'
               WHEN n%4=1 THEN 'new' ELSE 'in_progress' END;
      INSERT INTO issues(issue_number,title,description,priority,status,source,application_id,reporter_id,
                         assigned_to,assigned_group,created_at,updated_at,resolved_at,first_response_at)
        VALUES(next_id('issue'),titles[idx],'Investigate the service dashboard and recent deployments. Coordinate the response with the service owner.',
               (ARRAY['high','medium','low','critical','medium','high','medium','low'])[idx],state,'monitoring',apps[idx],
               operator_id,members[1+(n%4)],group_id,stamp,LEAST(now(),stamp+interval '3 hours'),
               CASE WHEN state='resolved' THEN LEAST(now(), stamp+make_interval(hours=>2+n%20)) END,
               CASE WHEN state<>'new' THEN LEAST(now(),stamp+interval '12 minutes') END);
    END LOOP;
  END LOOP;
  FOR i IN 1..4 LOOP
    INSERT INTO change_requests(change_number,title,description,type,risk_level,status,application_id,requester_id,
                                implementer_id,planned_start,planned_end,created_at)
      VALUES(next_id('change'),(ARRAY['Rotate gateway certificates','Roll out reporting index update','Upgrade portal database replicas','Deploy billing reconciliation job'])[i],
             'Staged rollout during the maintenance window with a service owner on call.','normal',
             (ARRAY['low','medium','high','low'])[i],'scheduled',apps[i],operator_id,members[i],
             now()+make_interval(days=>i,hours=>1),now()+make_interval(days=>i,hours=>2), now()-make_interval(hours=>15*i));
  END LOOP;
  INSERT INTO catalog_categories(name,description) VALUES('Employee services','Access, equipment and workplace support') RETURNING id INTO category;
  FOR i IN 1..4 LOOP
    INSERT INTO catalog_items(name,short_description,category_id,expected_completion_days,fulfillment_group_id)
      VALUES((ARRAY['Application access','Development environment','New starter equipment','Data workspace'])[i],
        (ARRAY['Request access to a production service.','Provision a development workspace.','Order a laptop and peripherals.','Set up a shared analytics workspace.'])[i],
        category,i,group_id) RETURNING id INTO item;
    INSERT INTO service_requests(request_number,catalog_item_id,requester_id,assigned_to,status,created_at)
      VALUES(next_id('request'),item,members[i],operator_id,
        (ARRAY['submitted','in_progress','pending_approval','submitted'])[i], now()-make_interval(hours=>i*4));
  END LOOP;
  INSERT INTO kb_articles(article_number,title,slug,content,summary,status,author_id,published_at)
    VALUES(next_id('KB'),'Hand off an active incident','incident-handoff',
      'Document customer impact, recent changes, the current hypothesis, and the next decision. Assign an incoming owner and confirm the escalation contact before ending the shift.',
      'Checklist for handing an active incident to the next shift.','published',operator_id,now());
  INSERT INTO oncall_schedules(name,description,group_id) VALUES('Platform primary','Production support rotation',group_id) RETURNING id INTO schedule;
  FOR i IN 1..4 LOOP
    INSERT INTO oncall_rotations(schedule_id,user_id,position) VALUES(schedule,members[i],i);
    INSERT INTO oncall_shifts(schedule_id,user_id,start_time,end_time)
      VALUES(schedule,members[i],date_trunc('day',now())+make_interval(days=>(i-1)*7-1),date_trunc('day',now())+make_interval(days=>i*7-1));
  END LOOP;
END
$sample$;
