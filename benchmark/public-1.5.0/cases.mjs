// Public inputs only. Start with the 20 shipped inputs. Two more per parameterized tool.
export const extra = {
 pypi_release:[{project:'requests',version:'2.32.3'},{project:'flask',version:'3.1.0'}],
 npm_latest:['react','lodash'].map(x=>({package:x})),
 npm_downloads:['react','typescript'].map(x=>({package:x})),
 npm_search:[{terms:'csv parser',count:1},{terms:'json schema',count:10}],
 place_search:[{name:'Tokyo',count:1},{name:'Paris',count:10}],
 postal_places:[{country:'us',postal:'10001'},{country:'de',postal:'10115'}],
 holiday_calendar:[{country:'DE',year:2026},{country:'US',year:2026}],
 gitlab_project:[{id:13083},{id:250833}],
 gitlab_issues:[{id:278964,count:1,page:2},{id:278964,count:10,page:3}],
 book_search:[{terms:'dune',count:1},{terms:'sherlock holmes',count:10}],
 journal_info:['1476-4687','0036-8075'].map(issn=>({issn})),
 artwork_info:[6565,111628].map(id=>({id})),
 tv_show:[1,169].map(id=>({id})),
 github_repo:[{owner:'microsoft',repo:'vscode'},{owner:'python',repo:'cpython'}],
 github_release:[{owner:'nodejs',repo:'node'},{owner:'microsoft',repo:'vscode'}],
 github_pulls:[{owner:'nodejs',repo:'node',count:1,page:1},{owner:'microsoft',repo:'vscode',count:10,page:2}],
 github_runs:[{owner:'cli',repo:'cli',count:1,page:2},{owner:'cli',repo:'cli',count:10,page:3}]
};
// Direct accessors independent of the policy interpreter. Return keys in canonical order.
export const selectors={
 pypi_release:r=>({name:r.info.name,python:r.info.requires_python,version:r.info.version,yanked:r.info.yanked}),
 npm_latest:r=>({name:r.name,tarball:r.dist.tarball,version:r.version}),
 npm_downloads:r=>({downloads:r.downloads,end:r.end,name:r.package,start:r.start}),
 npm_search:r=>r.objects.map(({package:p})=>({name:p.name,url:p.links.npm,version:p.version})),
 place_search:r=>r.results.map(x=>({country:x.country_code,id:x.id,name:x.name,timezone:x.timezone})),
 postal_places:r=>r.places.map(x=>({abbreviation:x['state abbreviation'],name:x['place name'],state:x.state})),
 holiday_calendar:r=>r.map(x=>({date:x.date,name:x.name,national:x.nationalHoliday})),
 berlin_conditions:r=>({code:r.current.weather_code,daylight:r.current.is_day,time:r.current.time}),
 gitlab_project:r=>({lastActivity:r.last_activity_at,path:r.path_with_namespace,visibility:r.visibility}),
 gitlab_issues:r=>r.map(x=>({issue:x.iid,state:x.state,title:x.title,url:x.web_url})),
 github_status:r=>({indicator:r.status.indicator,message:r.status.description,updated:r.page.updated_at}),
 cloudflare_incidents:r=>r.incidents.map(x=>({impact:x.impact,link:x.shortlink,name:x.name,status:x.status})),
 book_search:r=>r.docs.map(x=>({editions:x.edition_count,key:x.key,title:x.title})),
 journal_info:r=>({dois:r.message.counts['total-dois'],publisher:r.message.publisher,title:r.message.title}),
 artwork_info:r=>({artist:r.data.artist_title,date:r.data.date_display,publicDomain:r.data.is_public_domain,title:r.data.title}),
 tv_show:r=>({premiered:r.premiered,status:r.status,title:r.name,url:r.url}),
 github_repo:r=>({archived:r.archived,branch:r.default_branch,forks:r.forks_count,stars:r.stargazers_count}),
 github_release:r=>({published:r.published_at,tag:r.tag_name,url:r.html_url}),
 github_pulls:r=>r.map(x=>({number:x.number,title:x.title,url:x.html_url})),
 github_runs:r=>r.workflow_runs.map(x=>({conclusion:x.conclusion,run:x.id,status:x.status,url:x.html_url}))
};
